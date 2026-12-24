"""Read-only question tools for the hub's AI assistant (GET /api/hub-assistant/catalog, POST /api/hub-assistant/run).

The numbers are worked out from the same data the dashboard screens use, with the same definitions:
  tracker/dashboard/threads.json   one row per client conversation (built by dashboard_export.py)
  tracker/dashboard/daily.json     emails per day by kind
  tracker/emails_master.jsonl      the permanent email record (only to place sorter labels in conversations)
  log/<month>.jsonl                the inbox sorter's Complaint / Query label per email
  tracker/classify/labels_final.jsonl   the one-off Complaint / Query labels for older mail

Nothing here writes, sends, or starts a collection: in database mode it has its own connection, opened with
default_transaction_read_only=on and a 15 s statement_timeout. Results never contain email addresses, phone
numbers, PAN or message text; subjects (shown on the Pending replies screen) are scrubbed of those too.
"""
from __future__ import annotations

import hashlib
import json
import logging
import math
import re
import threading
from collections import Counter, defaultdict
from datetime import date, timedelta
from pathlib import Path

import datastore
import mailstats

HERE = Path(__file__).parent
log = logging.getLogger("hub_assistant")

RESULT_CAP = 20_000          # characters of result JSON
STATEMENT_TIMEOUT_MS = 15_000

THREADS = ("tracker", "dashboard/threads.json")
DAILY = ("tracker", "dashboard/daily.json")
TRACKER_STATE = ("tracker", "state.json")
MASTER = ("tracker", "emails_master.jsonl")
OLD_LABELS = ("tracker", "classify/labels_final.jsonl")

CATEGORIES = [name for name, _ in mailstats.CATEGORIES] + ["Other"]
THEMES = re.findall(r'^\s+- "(.+?)"\s*$', (HERE / "enrich_prompt.md").read_text(encoding="utf-8").split("- question:")[0],
                    re.M) + ["Not tagged yet"]
CHANNELS = ["Direct", "via smallcase"]
STATUS_IN = {"pending": "Awaiting our reply", "replied": "Replied", "closed_by_client": "Closed by client"}
STATUS_OUT = {v: k for k, v in STATUS_IN.items()}
SENTIMENTS = ["positive", "neutral", "negative"]
NON_CLIENT = "Non-client (vendor / spam / system)"


class ToolError(Exception):
    def __init__(self, status, detail):
        super().__init__(detail)
        self.status, self.detail = status, detail


# ---------- reading the data (read-only, cached by version) ----------

class _Source:
    """Reads the engine's files from the database (own read-only connection) or the data folder."""

    def __init__(self):
        self.lock = threading.Lock()
        self.conn = None
        self.files = {}      # key -> (version, bytes)
        self.derived = {}    # name -> (versions, value)

    # database
    def _connect(self):
        import psycopg
        url, kwargs = datastore.connect_args()
        kwargs = {**kwargs, "application_name": "email-tracker-hub-assistant",
                  "options": f"-c default_transaction_read_only=on -c statement_timeout={STATEMENT_TIMEOUT_MS}"}
        conn = psycopg.connect(url, **kwargs)
        conn.read_only = True
        return conn

    def _db(self, fn):
        """Run fn(conn) in a read-only transaction; one retry on a dropped connection."""
        import psycopg
        for attempt in (1, 2):
            try:
                if self.conn is None or self.conn.closed:
                    self.conn = self._connect()
                with self.conn.transaction():
                    return fn(self.conn)
            except psycopg.OperationalError:
                try:
                    if self.conn is not None:
                        self.conn.close()
                finally:
                    self.conn = None
                if attempt == 2:
                    raise

    @staticmethod
    def _rel(key):
        root, rel = key
        return f"tracker/{rel}" if root == "tracker" else rel

    def _db_versions(self, keys, with_logs):
        from psycopg import sql
        t = sql.Identifier(datastore.schema(), "files")
        rels = [self._rel(k) for k in keys]
        q = sql.SQL("SELECT path, max(id), count(*) FROM {} WHERE path = ANY(%s) OR (%s AND path LIKE 'log/%%.jsonl') "
                    "GROUP BY path").format(t)
        rows = self._db(lambda c: c.execute(q, (rels, with_logs)).fetchall())
        return {r[0]: (r[1], r[2]) for r in rows}

    def _db_fetch(self, rels):
        from psycopg import sql
        t = sql.Identifier(datastore.schema(), "files")
        q = sql.SQL("SELECT path, content FROM {} WHERE path = ANY(%s) ORDER BY path, id").format(t)
        rows = self._db(lambda c: c.execute(q, (list(rels),)).fetchall())
        out = defaultdict(list)
        for path, content in rows:
            out[path].append(bytes(content))
        return {p: b"".join(parts) for p, parts in out.items()}

    # folder
    @staticmethod
    def _disk(key):
        root, rel = key
        base = datastore.tracker_root() if root == "tracker" else datastore.data_root()
        return Path(base) / rel

    def load(self, keys, with_logs=False):
        """{rel path: bytes} for the given files (missing ones left out) and, with_logs, every sorter log."""
        with self.lock:
            if datastore.db_mode():
                versions = self._db_versions(keys, with_logs)
                stale = [p for p, v in versions.items() if self.files.get(p, (None,))[0] != v]
                if stale:
                    for p, data in self._db_fetch(stale).items():
                        self.files[p] = (versions[p], data)
            else:
                versions = {}
                paths = {self._rel(k): self._disk(k) for k in keys}
                if with_logs:
                    logdir = Path(datastore.data_root()) / "log"
                    if logdir.is_dir():
                        paths.update({f"log/{f.name}": f for f in sorted(logdir.glob("*.jsonl"))})
                for rel, f in paths.items():
                    if f.is_file():
                        st = f.stat()
                        versions[rel] = (st.st_mtime_ns, st.st_size)
                        if self.files.get(rel, (None,))[0] != versions[rel]:
                            self.files[rel] = (versions[rel], f.read_bytes())
            return {p: self.files[p][1] for p in versions if p in self.files}, tuple(sorted(versions.items()))

    def cached(self, name, versions, build):
        hit = self.derived.get(name)
        if hit and hit[0] == versions:
            return hit[1]
        value = build()
        self.derived[name] = (versions, value)
        return value


SOURCE = _Source()


def _jsonl(data: bytes):
    out = []
    for line in data.decode("utf-8", errors="replace").splitlines():
        if line.strip():
            try:
                out.append(json.loads(line))
            except json.JSONDecodeError:
                pass
    return out


def _dashboard():
    """(threads, daily, as_of) as the screens get them."""
    files, versions = SOURCE.load([THREADS, DAILY, TRACKER_STATE])

    def build():
        if "tracker/dashboard/threads.json" not in files:
            raise ToolError(503, "The Email tracker has no data yet: its first collection is still running.")
        threads = json.loads(files["tracker/dashboard/threads.json"])
        daily = json.loads(files.get("tracker/dashboard/daily.json", b"[]"))
        try:
            as_of = json.loads(files.get("tracker/state.json", b"{}")).get("last_result", {}).get("as_of")
        except (json.JSONDecodeError, AttributeError):
            as_of = None
        days = sorted(t["day"] for t in threads)
        first_day = {}
        for t in threads:
            if t["client"] not in first_day or t["day"] < first_day[t["client"]]:
                first_day[t["client"]] = t["day"]
        for t in threads:
            t["_new_client"] = first_day[t["client"]] == t["day"]
        return {"threads": threads, "daily": daily,
                "as_of": as_of or (days[-1] if days else None), "latest_day": days[-1] if days else None}
    return SOURCE.cached("dashboard", versions, build)


def _sorter_labels():
    """Every Complaint / Query label with its email's IST received date and its conversation's details."""
    files, versions = SOURCE.load([MASTER, OLD_LABELS, THREADS], with_logs=True)

    def build():
        labels = {}   # message id -> (label, confidence, received)
        for row in _jsonl(files.get("tracker/classify/labels_final.jsonl", b"")):
            if row.get("mid") and row.get("label") in ("COMPLAINT", "QUERY"):
                labels[row["mid"]] = (row["label"], row.get("confidence") or "", None)
        for rel in sorted(p for p in files if p.startswith("log/")):
            for row in _jsonl(files[rel]):
                if row.get("internetMessageId") and row.get("label") in ("COMPLAINT", "QUERY"):
                    labels[row["internetMessageId"]] = (row["label"], row.get("confidence") or "", row.get("received"))
        rows = _jsonl(files.get("tracker/emails_master.jsonl", b""))
        rows = [m for m in rows if m.get("mid") and m.get("received")]
        threads = mailstats.build_threads(rows)
        tags = {t["id"]: t for t in json.loads(files.get("tracker/dashboard/threads.json", b"[]"))}
        info = {}   # mid -> conversation details
        now = max((m["dt"] for m in rows), default=None)
        for key, msgs in threads.items():
            found = mailstats.analyse({key: msgs}, now)
            if not found:
                continue
            t = found[0]
            if t["is_client"]:
                tid = hashlib.md5(f"{t['client']}|{mailstats.norm_subject(t['subject'])}|{t['opened'].isoformat()}"
                                  .encode()).hexdigest()[:10]
                tag = tags.get(tid, {})
                d = {"category": t["category"], "channel": "via smallcase" if t["via_smallcase"] else "Direct",
                     "theme": tag.get("theme") or "Not tagged yet"}
            else:
                d = {"category": NON_CLIENT, "channel": "", "theme": ""}
            for m in msgs:
                info[m["mid"]] = d
        by_mid = {m["mid"]: m for m in rows}
        out = []
        for mid, (label, conf, received) in labels.items():
            m = by_mid.get(mid)
            received = received or (m or {}).get("received")
            if not received:
                continue
            d = info.get(mid) or {"category": "Not in the email record", "channel": "", "theme": ""}
            out.append({"label": label, "confidence": conf or "unknown", "day": _ist_day(received), **d})
        # Client emails (as the Workload screen counts them) without a label, to show what is not covered
        unlabelled = Counter(_ist_day(m["received"]) for m in rows
                             if m["kind"] == "inbound" and m["mid"] not in labels)
        return {"rows": out, "unlabelled": unlabelled}
    return SOURCE.cached("sorter", versions, build)


def _ist_day(received):
    return mailstats.parse_dt(received).astimezone(mailstats.IST).strftime("%Y-%m-%d")


# ---------- helpers that match the screens' arithmetic ----------

def _round1(v):
    return None if v is None else math.floor(v * 10 + 0.5) / 10


def _quantile(values, p):
    if not values:
        return None
    s = sorted(values)
    k = (len(s) - 1) * p
    f = int(math.floor(k))
    nxt = s[f + 1] if f + 1 < len(s) else s[f]
    return s[f] + (nxt - s[f]) * (k - f)


def _pct(a, b):
    return math.floor(a / b * 1000 + 0.5) / 10 if b else None


def _monday(day):
    d = date.fromisoformat(day)
    return (d - timedelta(days=d.weekday())).isoformat()


def _sunday(day):
    d = date.fromisoformat(day)
    return (d - timedelta(days=(d.weekday() + 1) % 7)).isoformat()


def _add(day, n):
    return (date.fromisoformat(day) + timedelta(days=n)).isoformat()


_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(\.[\w-]+)+")
_PHONE = re.compile(r"(?<!\w)(\+?\d[\d\s-]{8,}\d)(?!\w)")
_PAN = re.compile(r"\b[A-Za-z]{5}\d{4}[A-Za-z]\b")


def _scrub(text, n=140):
    s = _PAN.sub("[PAN]", _PHONE.sub("[number]", _EMAIL.sub("[email]", text or "")))
    s = re.sub(r"\s+", " ", s).strip()
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


def _reply_stats(rows, bands=False):
    fr = [t["first_response_bh"] for t in rows if t.get("first_response_bh") is not None]
    clock = [t["first_response_h"] for t in rows if t.get("first_response_h") is not None]
    out = {
        "conversations": len(rows),
        "answered": len(fr),
        "median_first_reply_working_h": _round1(_quantile(fr, 0.5)),
        "average_first_reply_working_h": _round1(sum(fr) / len(fr)) if fr else None,
        "slowest_10pct_first_reply_working_h": _round1(_quantile(fr, 0.9)),
        "median_first_reply_clock_h": _round1(_quantile(clock, 0.5)),
        "first_reply_within_4_working_h_pct": _pct(sum(v <= 4 for v in fr), len(fr)),
        "first_reply_within_1_working_day_pct": _pct(sum(v <= 9 for v in fr), len(fr)),
        "pending_no_reply_yet": sum(t["status"] == "Awaiting our reply" for t in rows),
        "replied": sum(t["status"] == "Replied" for t in rows),
        "closed_by_client": sum(t["status"] == "Closed by client" for t in rows),
        "with_chasers": sum(t["chasers"] > 0 for t in rows),
        "unhappy_in_tone": sum(t.get("sentiment") == "negative" for t in rows),
    }
    if bands:
        b = [("under_1h", 0, 1), ("1_to_4h", 1, 4), ("4h_to_1_day", 4, 9), ("1_to_2_days", 9, 18), ("over_2_days", 18, math.inf)]
        out["first_reply_bands_pct"] = {name: _pct(sum(lo <= v < hi for v in fr), len(fr)) for name, lo, hi in b}
    return out


def _fit(result):
    """Keep the result JSON under RESULT_CAP characters by shortening its longest list."""
    text = json.dumps(result, ensure_ascii=False)
    while len(text) > RESULT_CAP:
        lists = [(k, v) for k, v in result.items() if isinstance(v, list) and v]
        if not lists:
            break
        k, v = max(lists, key=lambda kv: len(json.dumps(kv[1], ensure_ascii=False)))
        keep = max(1, int(len(v) * 0.75)) if len(v) > 1 else 0
        result[k] = v[:keep]
        result["truncated"] = f"'{k}' was cut to {keep} items to fit; narrow the filters or lower 'limit' for the rest."
        text = json.dumps(result, ensure_ascii=False)
    return result


# ---------- input checking ----------

DATE = {"type": "string", "pattern": r"^\d{4}-\d{2}-\d{2}$"}


def _check(schema, value, where="input"):
    if schema.get("type") == "object":
        if not isinstance(value, dict):
            raise ToolError(400, f"{where} must be a JSON object.")
        props = schema.get("properties", {})
        extra = sorted(set(value) - set(props))
        if extra:
            raise ToolError(400, f"Unknown field(s) {', '.join(extra)}. Allowed: {', '.join(props) or 'none'}.")
        for req in schema.get("required", []):
            if req not in value:
                raise ToolError(400, f"Missing required field '{req}'.")
        for k, v in value.items():
            _check(props[k], v, k)
        return
    t = schema.get("type")
    if t == "string":
        if not isinstance(value, str):
            raise ToolError(400, f"'{where}' must be a string.")
        if "pattern" in schema and not re.match(schema["pattern"], value):
            raise ToolError(400, f"'{where}' must be a date written YYYY-MM-DD, e.g. 2026-11-01.")
        if "pattern" in schema:
            try:
                date.fromisoformat(value)
            except ValueError:
                raise ToolError(400, f"'{where}' is not a real calendar date: {value}.")
    elif t == "integer":
        if isinstance(value, bool) or not isinstance(value, int):
            raise ToolError(400, f"'{where}' must be a whole number.")
        if value < schema.get("minimum", -math.inf) or value > schema.get("maximum", math.inf):
            raise ToolError(400, f"'{where}' must be between {schema.get('minimum')} and {schema.get('maximum')}.")
    elif t == "boolean":
        if not isinstance(value, bool):
            raise ToolError(400, f"'{where}' must be true or false.")
    if "enum" in schema and value not in schema["enum"]:
        raise ToolError(400, f"'{where}' must be one of: {', '.join(map(str, schema['enum']))}.")


def _range(inp, a="date_from", b="date_to"):
    lo, hi = inp.get(a), inp.get(b)
    if lo and hi and lo > hi:
        raise ToolError(400, f"'{a}' ({lo}) is after '{b}' ({hi}).")
    return lo, hi


def _in_range(day, lo, hi):
    return (not lo or day >= lo) and (not hi or day <= hi)


# ---------- tools ----------

def conversation_stats(inp):
    data = _dashboard()
    lo, hi = _range(inp)
    stock, basket = (inp.get("stock") or "").strip().lower(), (inp.get("basket") or "").strip().lower()
    rows = [t for t in data["threads"] if _in_range(t["day"], lo, hi)
            and ("channel" not in inp or t["channel"] == inp["channel"])
            and ("category" not in inp or t["category"] == inp["category"])
            and ("theme" not in inp or (t.get("theme") or "Not tagged yet") == inp["theme"])
            and ("status" not in inp or t["status"] == STATUS_IN[inp["status"]])
            and ("sentiment" not in inp or t.get("sentiment") == inp["sentiment"])
            and (not stock or any(stock in s.lower() for s in t.get("stocks") or []))
            and (not basket or any(basket in s.lower() for s in t.get("baskets") or []))]
    bands = bool(inp.get("include_reply_bands"))
    group_by = inp.get("group_by", "none")
    result = {"as_of": data["as_of"], "opened_from": lo, "opened_to": hi,
              "filters": {k: inp[k] for k in ("channel", "category", "theme", "status", "sentiment", "stock", "basket") if k in inp},
              "total": _reply_stats(rows, bands)}
    if group_by != "none":
        keyf = {
            "month": lambda t: [t["day"][:7]],
            "week": lambda t: [_monday(t["day"])],
            "day": lambda t: [t["day"]],
            "category": lambda t: [t["category"]],
            "theme": lambda t: [t.get("theme") or "Not tagged yet"],
            "channel": lambda t: [t["channel"]],
            "status": lambda t: [STATUS_OUT.get(t["status"], t["status"])],
            "sentiment": lambda t: [t.get("sentiment") or "not tagged"],
            "stock": lambda t: sorted(set(t.get("stocks") or [])),
            "basket": lambda t: sorted(set(t.get("baskets") or [])),
            "weekday": lambda t: [t["weekday"]],
            "hour_ist": lambda t: [t["hour"]],
        }[group_by]
        groups = defaultdict(list)
        for t in rows:
            for k in keyf(t):
                groups[k].append(t)
        if group_by in ("month", "week", "day", "hour_ist"):
            order = sorted(groups)
        elif group_by == "weekday":
            order = [d for d in ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun") if d in groups]
        else:
            order = sorted(groups, key=lambda k: (-len(groups[k]), str(k)))
        limit = inp.get("limit", 40)
        result["group_by"] = group_by
        if group_by == "week":
            result["week_note"] = "Weeks start on Monday (as on the Overview charts); 'group' is the Monday."
        if group_by in ("stock", "basket"):
            result["note"] = f"A conversation naming several {group_by}s counts once under each."
        result["groups_total"] = len(order)
        timeline = group_by in ("month", "week", "day")
        shown = order[-limit:] if timeline else order[:limit]   # the latest periods, or the largest groups
        result["groups"] = [{"group": k, "share_pct": _pct(len(groups[k]), len(rows)), **_reply_stats(groups[k], bands)}
                            for k in shown]
        if len(order) > limit:
            result["groups_not_shown"] = (f"{len(order) - limit} earlier {group_by}s left out; narrow the dates or raise 'limit'"
                                          if timeline else f"{len(order) - limit} smaller groups left out; raise 'limit' to see them")
    return _fit(result)


def email_volume(inp):
    data = _dashboard()
    lo, hi = _range(inp)
    rows = [d for d in data["daily"] if _in_range(d["day"], lo, hi)]
    fields = ("client_emails", "our_replies", "smallcase_fyi", "auto_or_spam")
    sums = lambda rs: {f: sum(r.get(f, 0) for r in rs) for f in fields}
    group_by = inp.get("group_by", "month")
    result = {"as_of": data["as_of"], "received_from": lo, "received_to": hi,
              "record_starts": data["daily"][0]["day"] if data["daily"] else None, "total": sums(rows)}
    if group_by != "none":
        keyf = {"day": lambda d: d, "week": _monday, "month": lambda d: d[:7]}[group_by]
        groups = defaultdict(list)
        for r in rows:
            groups[keyf(r["day"])].append(r)
        result["group_by"] = group_by
        if group_by == "week":
            result["week_note"] = "Weeks start on Monday; 'group' is the Monday."
        result["groups"] = [{"group": k, **sums(groups[k])} for k in sorted(groups)]
    return _fit(result)


def list_pending(inp):
    data = _dashboard()
    lo, hi = _range(inp, "opened_from", "opened_to")
    rows = [t for t in data["threads"] if t["status"] == "Awaiting our reply"
            and ("channel" not in inp or t["channel"] == inp["channel"])
            and ("category" not in inp or t["category"] == inp["category"])
            and ("theme" not in inp or (t.get("theme") or "Not tagged yet") == inp["theme"])]
    age_bands = [("under_1_day", 0, 1), ("1_to_3_days", 1, 3), ("3_to_7_days", 3, 7), ("7_to_30_days", 7, 30),
                 ("over_30_days", 30, math.inf)]
    ageing = {name: sum(lo_ <= (t["waiting_days"] or 0) < hi_ for t in rows) for name, lo_, hi_ in age_bands}
    listed = [t for t in rows if _in_range(t["day"], lo, hi) and (t["waiting_days"] or 0) >= inp.get("min_waiting_days", 0)]
    if inp.get("sort", "longest_waiting") == "longest_waiting":
        listed.sort(key=lambda t: (-(t["waiting_days"] or 0), t["opened"]))
    else:
        listed.sort(key=lambda t: t["opened"], reverse=True)
    limit = inp.get("limit", 20)
    result = {
        "as_of": data["as_of"],
        "pending_total": len(rows),
        "pending_by_age": ageing,
        "matching": len(listed),
        "items": [{"opened": t["opened"].replace("T", " ") + " IST", "waiting_days": t["waiting_days"],
                   "category": t["category"], "theme": t.get("theme") or "Not tagged yet", "channel": t["channel"],
                   "chasers": t["chasers"], "our_replies": t["our_replies"], "subject": _scrub(t["subject"]),
                   "ticket": t.get("ticket") or ""} for t in listed[:limit]],
    }
    return _fit(result)


def weekly_review(inp):
    data = _dashboard()
    days = sorted(d["day"] for d in data["daily"])
    weeks = []
    if days:
        first, last = days[0], days[-1]
        s = _sunday(first)
        while _add(s, 6) < last:
            weeks.append({"start": s, "end": _add(s, 6), "partial": s < first})
            s = _add(s, 7)
    if not weeks:
        raise ToolError(503, "No completed week on record yet.")
    ids = [w["start"] for w in weeks]
    if "last_n_weeks" in inp and ("week_from" in inp or "week_to" in inp):
        raise ToolError(400, "Give either last_n_weeks, or week_from / week_to, not both.")
    if "last_n_weeks" in inp:
        i1 = len(ids) - 1
        i0 = max(0, i1 - inp["last_n_weeks"] + 1)
    else:
        def pick(field):
            s = _sunday(inp[field])
            if s not in ids:
                raise ToolError(400, f"'{field}' {inp[field]} is not in a completed week on record. Completed weeks "
                                     f"(Sunday to Saturday) run from {ids[0]} to {weeks[-1]['end']}.")
            return ids.index(s)
        # As on the screen: "to" defaults to the last completed week, "from" to the "to" week
        i1 = pick("week_to") if "week_to" in inp else len(ids) - 1
        i0 = pick("week_from") if "week_from" in inp else i1
        if i0 > i1:
            i0, i1 = i1, i0
    n = i1 - i0 + 1
    cur = (weeks[i0]["start"], weeks[i1]["end"])
    prev = (weeks[i0 - n]["start"], weeks[i0 - 1]["end"]) if i0 - n >= 0 else None
    within = lambda d, r: r is not None and r[0] <= d <= r[1]
    C = [t for t in data["threads"] if within(t["day"], cur)]
    P = [t for t in data["threads"] if within(t["day"], prev)] if prev else None

    def kpis(T, r):
        fr = [t["first_response_bh"] for t in T if t.get("first_response_bh") is not None]
        daily = [d for d in data["daily"] if within(d["day"], r)]
        return {
            "client_conversations": len(T),
            "client_emails_received": sum(d["client_emails"] for d in daily),
            "replies_we_sent": sum(d["our_replies"] for d in daily),
            "median_first_reply_working_h": _round1(_quantile(fr, 0.5)),
            "first_reply_within_4_working_h_pct": _pct(sum(v <= 4 for v in fr), len(fr)),
            "still_no_email_reply": sum(t["status"] == "Awaiting our reply" for t in T),
            "conversations_with_chasers": sum(t["chasers"] > 0 for t in T),
            "new_clients_writing_in": len({t["client"] for t in T if t["_new_client"]}),
            "unhappy_in_tone": sum(t.get("sentiment") == "negative" for t in T),
        }

    top = inp.get("top_n", 10)

    def count(T, get):
        c = Counter()
        for t in T or []:
            for x in set(get(t)):
                if x:
                    c[x] += 1
        return c

    def group(get):
        c, pv = count(C, get), count(P, get)
        ranked = sorted(c.items(), key=lambda kv: (-kv[1], kv[0]))
        return [{"name": k, "conversations": v, **({"previous": pv.get(k, 0)} if P is not None else {})}
                for k, v in ranked[:top]]

    faq = {}
    for t in C:
        if t.get("faq"):
            k = re.sub(r"\s+", " ", re.sub(r"[^a-z0-9 ]", "", t["faq"].lower())).strip()
            faq.setdefault(k, [t["faq"], 0])[1] += 1
    result = {
        "as_of": data["as_of"],
        "weeks": {"start": cur[0], "end": cur[1], "count": n, "partial_first_week": any(w["partial"] for w in weeks[i0:i1 + 1])},
        "previous": {"start": prev[0], "end": prev[1]} if prev else None,
        "completed_weeks_on_record": {"first_start": ids[0], "last_end": weeks[-1]["end"], "count": len(weeks)},
        "kpis": kpis(C, cur),
        "kpis_previous": kpis(P, prev) if P is not None else None,
        "topics": group(lambda t: [t.get("theme") or "Not tagged yet"]),
        "stocks": group(lambda t: t.get("stocks") or []),
        "baskets": group(lambda t: t.get("baskets") or []),
        "content_ideas": [{"question": _scrub(q, 200), "conversations": c}
                          for q, c in sorted(faq.values(), key=lambda x: -x[1])[:top]],
    }
    return _fit(result)


def complaint_query_stats(inp):
    data = _sorter_labels()
    lo, hi = _range(inp)
    rows = [r for r in data["rows"] if _in_range(r["day"], lo, hi)
            and ("label" not in inp or r["label"] == inp["label"].upper())
            and ("category" not in inp or r["category"] == inp["category"])]
    labelled_days = sorted({r["day"] for r in data["rows"]})
    spans = []
    for d in labelled_days:
        if spans and date.fromisoformat(d) - date.fromisoformat(spans[-1][1]) <= timedelta(days=3):
            spans[-1][1] = d
        else:
            spans.append([d, d])
    counts = lambda rs: {"complaints": sum(r["label"] == "COMPLAINT" for r in rs),
                         "queries": sum(r["label"] == "QUERY" for r in rs),
                         "low_confidence": sum(r["confidence"] == "low" for r in rs)}
    group_by = inp.get("group_by", "none")
    unl = sum(v for d, v in data["unlabelled"].items() if _in_range(d, lo, hi))
    result = {"received_from": lo, "received_to": hi,
              "filters": {k: inp[k] for k in ("label", "category") if k in inp},
              "labelled_date_spans": [{"from": a, "to": b} for a, b in spans],
              "total": counts(rows),
              "client_emails_without_a_label": unl}
    if group_by != "none":
        keyf = {"month": lambda r: r["day"][:7], "week": lambda r: _monday(r["day"]), "category": lambda r: r["category"],
                "theme": lambda r: r["theme"] or "(not a client conversation)", "channel": lambda r: r["channel"] or "(none)"}[group_by]
        groups = defaultdict(list)
        for r in rows:
            groups[keyf(r)].append(r)
        order = sorted(groups) if group_by in ("month", "week") else sorted(groups, key=lambda k: (-len(groups[k]), k))
        result["group_by"] = group_by
        result["groups"] = [{"group": k, **counts(groups[k])} for k in order]
    return _fit(result)


# ---------- catalog ----------

_STATUS = {"type": "string", "enum": list(STATUS_IN),
           "description": "pending = the client's last message has no email reply after it (screens: 'No reply on record yet'); "
                          "replied = our last email came after the client's last message; closed_by_client = the client's last "
                          "message only thanks / confirms / agrees."}
_CHANNEL = {"type": "string", "enum": CHANNELS, "description": "Direct = from the client; via smallcase = handed over by smallcase support."}
_CATEGORY = {"type": "string", "enum": CATEGORIES, "description": "Query type (keyword rules on the first message)."}
_THEME = {"type": "string", "enum": THEMES, "description": "Topic tag from the Weekly review (Claude's tag per conversation)."}

TOOLS = [
    {
        "name": "conversation_stats",
        "description": (
            "Client conversations (threads) counted by the date they were opened (IST date of the first client message), "
            "with the dashboard's reply-time figures: median / average / slowest-10% first reply in working hours, % first "
            "reply within 4 working hours and within 1 working day (9 h), and counts pending (no reply on record yet), "
            "replied, closed by client, with chasers, unhappy in tone. Filters combine; group_by splits the result. Use for "
            "'how many queries in Nov 2026', 'average/median reply time last month', 'query types this year', "
            "'how many refund conversations are pending', 'which stocks were asked about'."),
        "input_schema": {
            "type": "object",
            "properties": {
                "date_from": {**DATE, "description": "First opened date, inclusive (YYYY-MM-DD, IST). Omit for the start of the record."},
                "date_to": {**DATE, "description": "Last opened date, inclusive (YYYY-MM-DD, IST). Omit for the latest."},
                "channel": _CHANNEL,
                "category": _CATEGORY,
                "theme": _THEME,
                "status": _STATUS,
                "sentiment": {"type": "string", "enum": SENTIMENTS, "description": "Client's tone (tag); negative = 'Unhappy in tone'."},
                "stock": {"type": "string", "description": "Only conversations naming this stock (case-insensitive part of the name)."},
                "basket": {"type": "string", "description": "Only conversations about this basket (case-insensitive part of the name)."},
                "group_by": {"type": "string", "enum": ["none", "month", "week", "day", "category", "theme", "channel", "status",
                                                        "sentiment", "stock", "basket", "weekday", "hour_ist"],
                             "description": "Split the counts. week = weeks starting Monday. Default none."},
                "include_reply_bands": {"type": "boolean", "description": "Add the share of answered conversations by first-reply band (under 1 h, 1-4 h, 4 h-1 day, 1-2 days, over 2 days). Default false."},
                "limit": {"type": "integer", "minimum": 1, "maximum": 200, "description": "Most groups returned (default 40)."},
            },
            "required": [],
            "additionalProperties": False,
        },
    },
    {
        "name": "email_volume",
        "description": (
            "Individual emails per day in the research mailbox (the Workload screen), by IST received date: client emails "
            "received (including smallcase hand-overs), replies we sent, smallcase FYI copies, and automated / spam mail. "
            "Use for 'how many client emails came in during Nov 2026' (count of messages, not conversations)."),
        "input_schema": {
            "type": "object",
            "properties": {
                "date_from": {**DATE, "description": "First received date, inclusive (YYYY-MM-DD, IST)."},
                "date_to": {**DATE, "description": "Last received date, inclusive (YYYY-MM-DD, IST)."},
                "group_by": {"type": "string", "enum": ["none", "day", "week", "month"], "description": "Default month. week = weeks starting Monday."},
            },
            "required": [],
            "additionalProperties": False,
        },
    },
    {
        "name": "list_pending",
        "description": (
            "Conversations still pending (the client's latest message has no email reply from us on record), as on the "
            "Pending replies screen: total, counts by days waiting, and a list with opened time, days waiting, query type, "
            "topic, channel, chasers and subject (no client addresses). Waiting time is measured to the latest email on "
            "record ('as_of'), not to now. Some old items may have been handled by phone or in another thread."),
        "input_schema": {
            "type": "object",
            "properties": {
                "channel": _CHANNEL,
                "category": _CATEGORY,
                "theme": _THEME,
                "opened_from": {**DATE, "description": "Only list conversations opened on or after this date (IST)."},
                "opened_to": {**DATE, "description": "Only list conversations opened on or before this date (IST)."},
                "min_waiting_days": {"type": "integer", "minimum": 0, "maximum": 3650, "description": "Only list items waiting at least this many days."},
                "sort": {"type": "string", "enum": ["longest_waiting", "newest"], "description": "Default longest_waiting."},
                "limit": {"type": "integer", "minimum": 1, "maximum": 50, "description": "Items listed (default 20, max 50)."},
            },
            "required": [],
            "additionalProperties": False,
        },
    },
    {
        "name": "weekly_review",
        "description": (
            "The Weekly review tab for completed Sunday-to-Saturday weeks: conversations, client emails, replies sent, median "
            "first reply, % within 4 working h, still no reply, with chasers, new clients writing in, unhappy in tone, and "
            "the top topics, stocks, baskets and content ideas (general FAQ-style questions), each compared with the same "
            "number of weeks just before. Default: the last completed week."),
        "input_schema": {
            "type": "object",
            "properties": {
                "week_from": {**DATE, "description": "Any date in the first week wanted (its Sunday-Saturday week is used)."},
                "week_to": {**DATE, "description": "Any date in the last week wanted."},
                "last_n_weeks": {"type": "integer", "minimum": 1, "maximum": 52, "description": "Instead of dates: the last N completed weeks."},
                "top_n": {"type": "integer", "minimum": 1, "maximum": 30, "description": "Items per list (default 10)."},
            },
            "required": [],
            "additionalProperties": False,
        },
    },
    {
        "name": "complaint_query_stats",
        "description": (
            "Complaint vs query: the Inbox sorter's label on each incoming client email (what fills the Complaints and "
            "Queries folders in Outlook; not shown on the dashboard screens). Counts by IST received date, optionally by "
            "month / week or by the conversation's query type, topic or channel. Labels do not cover every date: check "
            "'labelled_date_spans' and 'client_emails_without_a_label' before comparing periods. Counts are emails, not "
            "conversations."),
        "input_schema": {
            "type": "object",
            "properties": {
                "date_from": {**DATE, "description": "First received date, inclusive (YYYY-MM-DD, IST)."},
                "date_to": {**DATE, "description": "Last received date, inclusive (YYYY-MM-DD, IST)."},
                "label": {"type": "string", "enum": ["complaint", "query"], "description": "Only this label."},
                "category": {"type": "string", "enum": CATEGORIES + [NON_CLIENT], "description": "Only emails in conversations of this query type."},
                "group_by": {"type": "string", "enum": ["none", "month", "week", "category", "theme", "channel"], "description": "Default none."},
            },
            "required": [],
            "additionalProperties": False,
        },
    },
]

RUN = {"conversation_stats": conversation_stats, "email_volume": email_volume, "list_pending": list_pending,
       "weekly_review": weekly_review, "complaint_query_stats": complaint_query_stats}
SCHEMAS = {t["name"]: t["input_schema"] for t in TOOLS}

BRIEF = f"""Email tracker: the research.smallcase@niveshaay.com mailbox (Niveshaay's smallcase client support), as on the dashboard's screens. It holds the Inbox, Sent Items and Archive since 23 Jul 2026, collected about once a day; every result has "as_of", the latest email on record. All dates and times are IST (UTC+5:30); dates are YYYY-MM-DD.

Two units, keep them apart:
- Emails: single messages, by the date they were received (email_volume). "Client emails" are messages from clients plus smallcase hand-overs; smallcase FYI copies and automated/spam mail are counted separately. "Emails received in November" = email_volume for 2026-11-01..2026-11-30.
- Conversations: client emails grouped by subject and client address (and by smallcase ticket number TKT-...), counted by the date they were opened = IST date of the first client message (conversation_stats). The dashboard's "client conversations" and "queries" are conversations. Vendor, cold-sales and system mail is left out. Month periods on the screens are opened dates in that month.

Who counts as a client query: an email from a client sent to us directly ("Direct"), or an email from smallcase handing a client's query to us ("via smallcase"). Not counted: smallcase replying to a client itself, ticket acknowledgements, feedback surveys, auto-replies.

Reply time: first reply = time from the first client message to our first email back, in working hours (Mon-Sat, 09:30-18:30 IST); one working day = 9 working hours. The target is 4 working hours. The screens show the median (and the slowest 10%), and % of answered conversations replied within 4 working hours and within 1 working day; an average is also available. Conversations with no reply are not in reply-time figures. A chaser is another client message sent before we replied.

Status of a conversation: pending ("No reply on record yet") = the client's last message has no email reply after it (it may have been handled by phone); replied = our last email came after the client's last message; closed_by_client = the client's last message only thanks, confirms or agrees. "Pending now" = list_pending (all open conversations, any opened date); waiting days are measured to as_of.

Query types (category), assigned by keywords in the subject and the first lines of the first message, first match wins: {', '.join(CATEGORIES)}. Only email previews (about 250 characters) were read, so some are mislabelled.

Topics, stocks, baskets, tone and content ideas come from a Claude tag per conversation (Weekly review); new conversations may show "Not tagged yet" until tagged. Topics: {', '.join(THEMES[:-1])}. "Unhappy in tone" = negative tone. The Weekly review uses completed Sunday-to-Saturday weeks and compares with the same number of weeks just before; the Overview's weekly charts use weeks starting Monday.

Complaint vs query: separately, an inbox sorter labels each incoming client email COMPLAINT (a grievance about something Niveshaay did wrong: wrong charges, unhappy with advice or treatment, paid service not delivered, threats to escalate to SEBI/SCORES) or QUERY (everything else, including refund follow-ups). This feeds the Outlook Complaints / Queries folders and is not on the dashboard screens; some dates have no labels (complaint_query_stats reports coverage). Counted per email.

The screens show client email addresses; these tools never return addresses, names, phone numbers or message text. Use counts; list_pending gives subjects only."""


def catalog():
    return {"brief": BRIEF, "tools": TOOLS}


def run(body):
    """body: the parsed POST JSON. Returns the result, or raises ToolError."""
    if not isinstance(body, dict):
        raise ToolError(400, 'Send a JSON object: {"tool": "<name>", "input": {...}}.')
    tool, inp = body.get("tool"), body.get("input", {})
    if not isinstance(tool, str) or not tool:
        raise ToolError(400, f"Missing 'tool'. Tools: {', '.join(RUN)}.")
    if tool not in RUN:
        raise ToolError(404, f"Unknown tool {tool!r}. Tools: {', '.join(RUN)}.")
    if inp is None:
        inp = {}
    _check(SCHEMAS[tool], inp)
    return RUN[tool](inp)
