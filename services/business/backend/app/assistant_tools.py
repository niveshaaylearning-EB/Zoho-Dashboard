"""What both assistants share: the lookup tool definitions, running a lookup, and the text that tells a
model what the data is and how the dashboard counts things.

Two users of it:
- routers/assistant.py — the admin-only assistant in this section (every column, incl. PAN and contacts).
- routers/hub_assistant.py — the hub's assistant (any role with the section): the same three lookups
  and the same definitions, with private columns blocked (hub_* below).

Keep the definitions here in step with src/dataEngine.js, so both assistants' numbers match the screen.
"""
import json
import re

from app import assistant_data as ad

INTRO = ("Niveshaay sells smallcase subscriptions (model portfolios); each row is one subscription cycle "
         "for one client.")


# ── The admin assistant's tools (unchanged from routers/assistant.py) ────────
_VIEW = {"type": "string", "enum": ["subscriptions", "cycles"],
         "description": "subscriptions = current state, one row per client per smallcase (their latest cycle). "
                        "cycles = every subscription cycle ever (history, movements over time)."}
_FILTER_OPS = ["equals", "not_equals", "in", "not_in", "contains", "not_contains",
               "gt", "gte", "lt", "lte", "between", "is_blank", "not_blank"]
_FILTER_VALUE = {"description": "A single value; a list for in/not_in; [from, to] (inclusive) for between; "
                                "omit for is_blank/not_blank."}
_FILTERS_DESC = ("All conditions must match (AND). Text comparisons ignore case and surrounding spaces. "
                 "Dates are YYYY-MM-DD.")
_BUCKETS = ["day", "month", "quarter", "year"]
_METRIC_OPS = ["count", "count_distinct", "sum", "avg", "median", "min", "max"]
_AGGREGATE_DESC = ("Count, add up, average etc. over the rows matching the filters, optionally broken down by "
                   "one or more columns (dates can be grouped by day/month/quarter/year). Use this for any "
                   "'how many', 'total', 'average', 'by broker/state/month' question. "
                   "For numbers of subscribers/investors use count_distinct on PAN, not count.")
_DISTINCT_DESC = ("The different values a column takes (with how many rows have each), e.g. to find the exact "
                  "spelling of a broker, offer code or smallcase before filtering on it.")

_FILTERS = {
    "type": "array",
    "description": _FILTERS_DESC,
    "items": {
        "type": "object",
        "properties": {
            "column": {"type": "string"},
            "op": {"type": "string", "enum": _FILTER_OPS},
            "value": _FILTER_VALUE,
        },
        "required": ["column", "op"],
    },
}
TOOLS = [
    {
        "name": "aggregate",
        "description": _AGGREGATE_DESC,
        "input_schema": {
            "type": "object",
            "properties": {
                "view": _VIEW,
                "filters": _FILTERS,
                "group_by": {"type": "array", "items": {"type": "object", "properties": {
                    "column": {"type": "string"},
                    "bucket": {"type": "string", "enum": _BUCKETS,
                               "description": "Only for date columns."},
                }, "required": ["column"]}},
                "metrics": {"type": "array", "description": "Defaults to a row count.", "items": {
                    "type": "object", "properties": {
                        "op": {"type": "string", "enum": _METRIC_OPS},
                        "column": {"type": "string", "description": "Not needed for count."},
                        "label": {"type": "string"},
                    }, "required": ["op"]}},
                "sort": {"type": "object", "properties": {
                    "by": {"type": "string", "description": "A metric label or group column."},
                    "desc": {"type": "boolean"}}},
                "limit": {"type": "integer", "description": "Max groups returned (default 50, max 500)."},
            },
            "required": ["view"],
        },
    },
    {
        "name": "list_rows",
        "description": "List individual rows (clients/subscriptions) matching the filters, with the chosen columns. "
                       "Use for 'which clients…', 'show me…', or to look up a specific person.",
        "input_schema": {
            "type": "object",
            "properties": {
                "view": _VIEW,
                "filters": _FILTERS,
                "columns": {"type": "array", "items": {"type": "string"}},
                "sort": {"type": "object", "properties": {"by": {"type": "string"}, "desc": {"type": "boolean"}}},
                "limit": {"type": "integer", "description": "Default 25, max 200."},
            },
            "required": ["view"],
        },
    },
    {
        "name": "distinct_values",
        "description": _DISTINCT_DESC,
        "input_schema": {
            "type": "object",
            "properties": {
                "view": _VIEW,
                "column": {"type": "string"},
                "filters": _FILTERS,
                "limit": {"type": "integer", "description": "Default 100, max 500."},
            },
            "required": ["view", "column"],
        },
    },
]


def run_tool(ds: ad.Dataset, name: str, args: dict) -> dict:
    """Runs one lookup. Raises ad.QueryError for a bad request."""
    view = args.get("view", "subscriptions")
    if name == "aggregate":
        return ad.aggregate(ds, view, args.get("filters"), args.get("group_by"), args.get("metrics"),
                            args.get("sort"), args.get("limit", 50))
    if name == "list_rows":
        return ad.list_rows(ds, view, args.get("filters"), args.get("columns"), args.get("sort"), args.get("limit", 25))
    if name == "distinct_values":
        return ad.distinct_values(ds, view, args.get("column"), args.get("filters"), args.get("limit", 100))
    raise ad.QueryError(f"Unknown tool {name}")


# ── What the data is and how the dashboard counts ────────────────────────────
def views_text(ds: ad.Dataset) -> str:
    return (f'- Private smallcases (name containing "private") are excluded everywhere, as on the dashboard.\n'
            f'- Two views: "subscriptions" ({len(ds.views["subscriptions"]):,} rows) = current state, one row per '
            f'client per smallcase, their latest cycle (Email+Scid identity; clients who only requested access are '
            f'left out). "cycles" ({len(ds.views["cycles"]):,} rows) = every cycle ever, for history and '
            f'month-by-month movement.')


def definitions_text(ds: ad.Dataset) -> str:
    """The "Dashboard definitions" block (no heading)."""
    return f"""- Subscriber / investor / client = a unique PAN → use count_distinct on PAN. A subscription = one client in one smallcase.
- Active = "{ad.IS_ACTIVE}" is Yes (Latest Subscription Status is SUBSCRIBED, GRACE PERIOD or SUBSCRIBED_USER_CANCELLED). "{ad.INVESTOR_ACTIVE}" = Yes when that PAN has any active subscription.
- "This month" on the dashboard = the month of the latest activity in the data, {ds.latest_activity:%B %Y} (latest activity date {ds.latest_activity:%d %b %Y}). Use that for "this month"/"MTD", and say so.
- Month-by-month movements count investors by "{ad.INVESTOR_ID}" (PAN, or email when PAN is blank) — use count_distinct on it for these:
  - New subscribers in a month = cycles view, Subscription Start Date in that month, Cycle Number ≤ 1. Renewals = same but Cycle Number > 1.
  - Exits in a month = cycles view, Cycle Level Status UNSUBSCRIBED, Cycle End Date in that month, and "{ad.INVESTOR_ACTIVE}" = No (an old cycle followed by a renewal isn't an exit).
- Money and wealth figures (Networth, Total PnL, Plan Amount, Offer Discount) are per subscription row; the dashboard averages them over active subscribers. Total PnL is a percentage return.
- REQUESTED_ACCESS rows are people who signed up but never paid.
- Cycle Level Status RENEWED = a cycle that ended and rolled into the client's next cycle. It is never active; it counts with the unsubscribed (ended) cycles. Only SUBSCRIBED, GRACE PERIOD and SUBSCRIBED_USER_CANCELLED are active. A client still counts as having left only when they did not carry on (see Exits).
- "Unique investors" on the dashboard = every distinct PAN in the file, including REQUESTED_ACCESS people."""


def headline_text(ds: ad.Dataset) -> str:
    return "\n".join(f"- {k}: {v:,}" for k, v in ds.headline.items())


# ── The hub's assistant: same lookups, private columns blocked ───────────────
HUB_LIST_DEFAULT, HUB_LIST_MAX = 20, 50
HUB_RESULT_CHARS = 20000

# Personal details and identifiers. Matched on the column name (whole words, any case), so a later
# upload with e.g. "Mobile", "Address" or "Pincode" is covered without a change here.
_PII_NAME = re.compile(
    r"\b(pan|dob|date of birth|birth ?date|birthday|e-?mail|mail id|phone|mobile|contact|whatsapp|address|"
    r"pin ?code|zip|postal|bank|account|ifsc|upi|aadha?ar|passport|kyc|invoice|investor id|client id|user id)\b",
    re.IGNORECASE)
# Identity columns allowed only inside count_distinct (a count, never a value): how many subscribers.
HUB_COUNT_ONLY = (ad.INVESTOR_ID, "PAN")
# Columns shown by list_rows when none are asked for (those present in the file).
_HUB_LIST_COLUMNS = ("User Name", "Smallcase Name", "Cycle Number", "Latest Subscription Status",
                     "Cycle Level Status", "Subscription Start Date", "Cycle End Date", "Plan Amount")


def hub_blocked_columns(ds: ad.Dataset) -> list:
    """The private columns of this dataset, in file order."""
    return [c for c in ds.columns if c in HUB_COUNT_ONLY or _PII_NAME.search(c)]


def _hub_allowed_columns(ds: ad.Dataset) -> list:
    blocked = set(hub_blocked_columns(ds))
    return [c for c in ds.columns if c not in blocked]


def _hub_filters_schema() -> dict:
    return {
        "type": "array",
        "description": _FILTERS_DESC,
        "items": {
            "type": "object",
            "properties": {
                "column": {"type": "string", "description": "A column from the brief's column list."},
                "op": {"type": "string", "enum": _FILTER_OPS},
                "value": _FILTER_VALUE,
            },
            "required": ["column", "op"],
            "additionalProperties": False,
        },
    }


def hub_tools() -> list:
    """The hub's tool definitions: fixed order and wording (they don't depend on the upload)."""
    view = _VIEW
    filters = _hub_filters_schema()
    return [
        {
            "name": "aggregate",
            "description": _AGGREGATE_DESC.replace(
                "use count_distinct on PAN, not count.",
                "use count_distinct on PAN (or on \"Investor ID\" for month-by-month movements), not count. "
                "PAN and Investor ID can only be counted this way; their values are never shown."),
            "input_schema": {
                "type": "object",
                "properties": {
                    "view": view,
                    "filters": filters,
                    "group_by": {"type": "array", "items": {"type": "object", "properties": {
                        "column": {"type": "string", "description": "A column from the brief's column list."},
                        "bucket": {"type": "string", "enum": _BUCKETS, "description": "Only for date columns."},
                    }, "required": ["column"], "additionalProperties": False}},
                    "metrics": {"type": "array", "description": "Defaults to a row count.", "items": {
                        "type": "object", "properties": {
                            "op": {"type": "string", "enum": _METRIC_OPS},
                            "column": {"type": "string", "description": "Not needed for count."},
                            "label": {"type": "string"},
                        }, "required": ["op"], "additionalProperties": False}},
                    "sort": {"type": "object", "properties": {
                        "by": {"type": "string", "description": "A metric label or group column."},
                        "desc": {"type": "boolean"}}, "required": ["by"], "additionalProperties": False},
                    "limit": {"type": "integer", "description": "Max groups returned (default 50, max 500)."},
                },
                "required": ["view"],
                "additionalProperties": False,
            },
        },
        {
            "name": "list_rows",
            "description": "List individual rows (clients/subscriptions) matching the filters, with the chosen "
                           "columns. Use for 'which clients…' or 'show me…'. Contact details, PAN, date of birth "
                           "and other identifiers are not available. Default columns: client name, smallcase, "
                           "cycle, statuses, start/end dates, plan amount.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "view": view,
                    "filters": filters,
                    "columns": {"type": "array", "items": {"type": "string"},
                                "description": "Columns from the brief's column list."},
                    "sort": {"type": "object", "properties": {"by": {"type": "string"}, "desc": {"type": "boolean"}},
                             "required": ["by"], "additionalProperties": False},
                    "limit": {"type": "integer",
                              "description": f"Default {HUB_LIST_DEFAULT}, max {HUB_LIST_MAX}."},
                },
                "required": ["view"],
                "additionalProperties": False,
            },
        },
        {
            "name": "distinct_values",
            "description": _DISTINCT_DESC,
            "input_schema": {
                "type": "object",
                "properties": {
                    "view": view,
                    "column": {"type": "string", "description": "A column from the brief's column list."},
                    "filters": filters,
                    "limit": {"type": "integer", "description": "Default 100, max 500."},
                },
                "required": ["view", "column"],
                "additionalProperties": False,
            },
        },
    ]


HUB_TOOL_NAMES = ("aggregate", "list_rows", "distinct_values")


def hub_brief(ds: ad.Dataset) -> str:
    """What the hub's model is told about this section. No current time in it (the hub adds today's date),
    so it stays the same until a new file is uploaded; built once per loaded dataset."""
    cached = getattr(ds, "_hub_brief", None)
    if cached is not None:
        return cached
    blocked = hub_blocked_columns(ds)
    count_only = [c for c in HUB_COUNT_ONLY if c in ds.cols]
    count_lines = "\n".join(
        f"- {c}: identifier, {len({ds.cols[c][i] for i in ds.views['cycles']} - {''}):,} different values "
        "(count_distinct only; values never shown)" for c in count_only)
    text = f"""Business analysis: the subscription data behind Niveshaay's Equity Business Dashboard. {INTRO}

How to use it
- Use the lookup tools for any number or list; never estimate. Use the dashboard's definitions below so numbers match what people see on screen; if a question is ambiguous (e.g. "customers" could mean subscribers or subscriptions), pick the dashboard's meaning and say which you used.
- Private details are not available: {", ".join(blocked) or "none"}. They can't be listed, filtered, grouped or sorted on; {" and ".join(count_only) or "PAN"} may be used only inside count_distinct, to count unique investors.

Dataset
- File: {ds.file_name}; uploaded {ds.uploaded_at:%d %b %Y}. {ds.n:,} rows in the file.
{views_text(ds)}

Dashboard definitions
{definitions_text(ds)}

Headline numbers (as shown on the dashboard)
{headline_text(ds)}

Columns (view "cycles"; the same columns exist in "subscriptions")
{ds.describe(exclude=set(blocked))}
{count_lines}
"""
    ds._hub_brief = text
    return text


def _hub_column(ds: ad.Dataset, name, where: str, count_only_ok: bool = False) -> str:
    if not isinstance(name, str) or not name.strip():
        raise ad.QueryError(f"{where}: a column name is needed")
    allowed = _hub_allowed_columns(ds)
    try:
        col = ad._resolve_column(ds, name)
    except ad.QueryError:
        raise ad.QueryError(f'{where}: unknown column "{name}". Available: {", ".join(allowed)}')
    if col in allowed:
        return col
    if count_only_ok and col in HUB_COUNT_ONLY:
        return col
    if col in HUB_COUNT_ONLY:
        raise ad.QueryError(f'{where}: "{col}" is private; it can only be counted with an aggregate metric '
                            f'{{"op": "count_distinct", "column": "{col}"}}')
    raise ad.QueryError(f'{where}: "{col}" is private and not available. Available: {", ".join(allowed)}')


def _keys(obj, allowed: tuple, where: str, required: tuple = ()) -> dict:
    if not isinstance(obj, dict):
        raise ad.QueryError(f"{where} must be an object")
    extra = [k for k in obj if k not in allowed]
    if extra:
        raise ad.QueryError(f"{where}: unknown field(s) {', '.join(map(str, extra))}; allowed: {', '.join(allowed)}")
    missing = [k for k in required if k not in obj]
    if missing:
        raise ad.QueryError(f"{where}: missing {', '.join(missing)}")
    return obj


def _int_limit(v, default: int, top: int, where: str) -> int:
    if v is None:
        return default
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v != int(v):
        raise ad.QueryError(f"{where}: limit must be a whole number")
    return max(1, min(int(v), top))


def _hub_filters(ds: ad.Dataset, filters) -> list:
    if filters is None:
        return []
    if not isinstance(filters, list):
        raise ad.QueryError("filters must be a list of {column, op, value} objects")
    out = []
    for n, f in enumerate(filters):
        where = f"filters[{n}]"
        _keys(f, ("column", "op", "value"), where, ("column", "op"))
        if f["op"] not in _FILTER_OPS:
            raise ad.QueryError(f'{where}: unknown op "{f["op"]}"; use one of {", ".join(_FILTER_OPS)}')
        out.append({**f, "column": _hub_column(ds, f["column"], where)})
    return out


def _hub_sort(sort, where: str) -> dict | None:
    if sort is None:
        return None
    _keys(sort, ("by", "desc"), where, ("by",))
    if not isinstance(sort["by"], str):
        raise ad.QueryError(f"{where}.by must be text")
    if "desc" in sort and not isinstance(sort["desc"], bool):
        raise ad.QueryError(f"{where}.desc must be true or false")
    return sort


def hub_check(ds: ad.Dataset, name: str, args) -> dict:
    """Validates a hub lookup and returns the arguments to run it with (columns resolved to their real
    names). Raises ad.QueryError, with a message the model can act on, for anything not allowed."""
    if not isinstance(args, dict):
        raise ad.QueryError("input must be an object")
    if name == "aggregate":
        _keys(args, ("view", "filters", "group_by", "metrics", "sort", "limit"), "input", ("view",))
    elif name == "list_rows":
        _keys(args, ("view", "filters", "columns", "sort", "limit"), "input", ("view",))
    else:
        _keys(args, ("view", "column", "filters", "limit"), "input", ("view", "column"))
    if args["view"] not in ("subscriptions", "cycles"):
        raise ad.QueryError('view must be "subscriptions" or "cycles"')
    out = {"view": args["view"], "filters": _hub_filters(ds, args.get("filters"))}

    if name == "aggregate":
        group_by = args.get("group_by") or []
        if not isinstance(group_by, list):
            raise ad.QueryError("group_by must be a list of {column, bucket} objects")
        groups = []
        for n, g in enumerate(group_by):
            g = {"column": g} if isinstance(g, str) else g
            _keys(g, ("column", "bucket"), f"group_by[{n}]", ("column",))
            if g.get("bucket") is not None and g["bucket"] not in _BUCKETS:
                raise ad.QueryError(f"group_by[{n}]: bucket must be one of {', '.join(_BUCKETS)}")
            groups.append({**g, "column": _hub_column(ds, g["column"], f"group_by[{n}]")})
        metrics = args.get("metrics") or [{"op": "count"}]
        if not isinstance(metrics, list):
            raise ad.QueryError("metrics must be a list of {op, column, label} objects")
        ms = []
        for n, m in enumerate(metrics):
            where = f"metrics[{n}]"
            _keys(m, ("op", "column", "label"), where, ("op",))
            if m["op"] not in _METRIC_OPS:
                raise ad.QueryError(f'{where}: unknown op "{m["op"]}"; use one of {", ".join(_METRIC_OPS)}')
            if m["op"] == "count":
                ms.append({k: v for k, v in m.items() if k != "column"})
                continue
            if m.get("column") is None:
                raise ad.QueryError(f'{where}: "{m["op"]}" needs a column')
            col = _hub_column(ds, m["column"], where, count_only_ok=m["op"] == "count_distinct")
            ms.append({**m, "column": col})
        out.update(group_by=groups, metrics=ms, limit=_int_limit(args.get("limit"), 50, 500, "aggregate"))
        sort = _hub_sort(args.get("sort"), "sort")
        if sort:
            labels = [f"{g['column']} ({g['bucket']})" if g.get("bucket") else g["column"] for g in groups]
            labels += [m.get("label") or (m["op"] if m["op"] == "count" else f"{m['op']}({m['column']})") for m in ms]
            if sort["by"] not in labels:
                raise ad.QueryError(f"sort.by must be one of the result's columns: {', '.join(labels)}")
            out["sort"] = sort
        return out

    if name == "list_rows":
        columns = args.get("columns")
        if columns is not None and not isinstance(columns, list):
            raise ad.QueryError("columns must be a list of column names")
        cols = [_hub_column(ds, c, f"columns[{n}]") for n, c in enumerate(columns or [])]
        out["columns"] = list(dict.fromkeys(cols)) or [c for c in _HUB_LIST_COLUMNS if c in ds.cols]
        sort = _hub_sort(args.get("sort"), "sort")
        if sort:
            out["sort"] = {**sort, "by": _hub_column(ds, sort["by"], "sort.by")}
        out["limit"] = _int_limit(args.get("limit"), HUB_LIST_DEFAULT, HUB_LIST_MAX, "list_rows")
        return out

    out["column"] = _hub_column(ds, args["column"], "column")
    out["limit"] = _int_limit(args.get("limit"), 100, 500, "distinct_values")
    return out


def hub_run(ds: ad.Dataset, name: str, args) -> dict:
    """Checks and runs one hub lookup; the result is cut down to fit HUB_RESULT_CHARS of JSON."""
    if name not in HUB_TOOL_NAMES:
        raise ad.QueryError(f"Unknown tool {name}")
    checked = hub_check(ds, name, args)
    result = run_tool(ds, name, checked)
    return _fit(result)


def _size(obj) -> int:
    return len(json.dumps(obj, ensure_ascii=False, default=str))


def _fit(result: dict) -> dict:
    if _size(result) <= HUB_RESULT_CHARS:
        return result
    key = "values" if "values" in result else "rows"
    items = list(result.get(key) or [])
    total = len(items)
    lo, hi = 0, total          # largest number of items that still fits
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if _size({**result, key: items[:mid], "truncated": True, "note": "x" * 160}) <= HUB_RESULT_CHARS:
            lo = mid
        else:
            hi = mid - 1
    note = (f"Result cut short to fit the size limit: {lo} of {total} {key} shown. "
            "Narrow the filters, choose fewer columns or lower the limit.")
    return {**result, key: items[:lo], "truncated": True, "note": note}
