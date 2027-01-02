"""Password-protected web server for the mailbox dashboard.

Every page needs the DASHBOARD_PASSWORD (browser sign-in box; any user name, or
DASHBOARD_USER if set). Only /health answers without it, for Easypanel's checks.

  /                     the dashboard
  /data/threads.json    conversations (built by tracker.py)
  /data/daily.json      emails per day
  /status               when the data was last refreshed
  /admin                upload the laptop's emails_master.jsonl once (older mail), refresh now
  /api/hub-assistant/catalog   GET: read-only question tools for the hub's AI assistant (hub_assistant.py)
  /api/hub-assistant/run       POST {"tool", "input"}: run one of them
  /mail/...             the Email section's mailbox access (mail_api.py): folders, lists, threads,
                        attachments, read/flag/move and replies. Only the Niveshaay app calls these.
"""
import base64
import hmac
import json
import logging
import os
import threading
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import datastore
import hub_assistant
import mail_api

HERE = Path(__file__).parent
WEB = HERE / "web"
MAX_UPLOAD = 100 * 1024 * 1024
STATIC = {"/admin": ("admin.html", "text/html; charset=utf-8"),
          "/dash.js": ("dash.js", "application/javascript; charset=utf-8")}

log = logging.getLogger("web")


class Handler(BaseHTTPRequestHandler):
    tracker_lock: threading.Lock = None
    refresh = None          # callable that collects new mail and rebuilds
    tracker_data = None     # Path, or datastore.DataPath when the data is in the database

    def log_message(self, fmt, *args):  # keep the logs to errors only
        pass

    # ----- helpers -----
    def _authorised(self):
        password = os.environ.get("DASHBOARD_PASSWORD", "")
        if not password:
            return False
        header = self.headers.get("Authorization", "")
        if not header.startswith("Basic "):
            return False
        try:
            user, _, given = base64.b64decode(header[6:]).decode("utf-8").partition(":")
        except Exception:
            return False
        want_user = os.environ.get("DASHBOARD_USER", "")
        user_ok = not want_user or hmac.compare_digest(user, want_user)
        return user_ok and hmac.compare_digest(given.encode(), password.encode())

    def _send(self, code, body, ctype="application/json; charset=utf-8", extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body)
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        # Only the Niveshaay app (FRAME_ANCESTORS, its web origin) may show this page inside its
        # Email tracker section; every other site is still refused. Without it: never framed.
        ancestors = os.environ.get("FRAME_ANCESTORS", "").strip()
        if ancestors:
            self.send_header("Content-Security-Policy", f"frame-ancestors {ancestors}")
        else:
            self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _gate(self):
        if self.path == "/health":
            self._send(200, {"ok": True})
            return False
        if LOCAL_ONLY:   # laptop mode: only reachable from this computer, no password
            # Refuse other websites: the Host must be this computer (stops DNS-rebinding reads), and
            # actions need a custom header, which a cross-site page can't send without our approval
            host = (self.headers.get("Host") or "").split(":")[0]
            if host not in ("127.0.0.1", "localhost"):
                self._send(403, "Forbidden", "text/plain; charset=utf-8")
                return False
            if self.command == "POST" and self.headers.get("X-Dashboard") != "1":
                self._send(403, "Forbidden", "text/plain; charset=utf-8")
                return False
            return True
        if not os.environ.get("DASHBOARD_PASSWORD"):
            self._send(503, "Set DASHBOARD_PASSWORD in Easypanel to open the dashboard.", "text/plain; charset=utf-8")
            return False
        if not self._authorised():
            self._send(401, "Sign in required", "text/plain; charset=utf-8",
                       {"WWW-Authenticate": 'Basic realm="Mailbox dashboard", charset="UTF-8"'})
            return False
        return True

    def _failed(self):
        """An unexpected error (e.g. the database can't be reached): log it and close the connection without an
        answer, as before the move to the database. The hub then answers its own 503 ("The Email tracker is
        starting up or unavailable - try again in a minute."), so the dashboard shows the same message as before."""
        log.exception("Request failed: %s %s", self.command, self.path.split("?")[0])
        self.close_connection = True

    # ----- routes -----
    def do_GET(self):
        try:
            self._get()
        except Exception:
            self._failed()

    def do_POST(self):
        try:
            self._post()
        except Exception:
            self._failed()

    def _get(self):
        if not self._gate():
            return
        path = self.path.split("?")[0]
        if path in ("/", "/index.html"):
            # The same page as the claude.ai dashboard (page.html), inside a standalone shell
            page = (WEB / "shell.html").read_text(encoding="utf-8").replace(
                "<!--PAGE-->", (WEB / "page.html").read_text(encoding="utf-8"))
            return self._send(200, page, "text/html; charset=utf-8")
        if path in STATIC:
            name, ctype = STATIC[path]
            f = WEB / name
            return self._send(200, f.read_bytes(), ctype) if f.exists() else self._send(404, "Not found", "text/plain")
        if path in ("/data/threads.json", "/data/daily.json"):
            f = self.tracker_data / "dashboard" / path.rsplit("/", 1)[1]
            try:
                body = datastore.read_bytes_cached(f)
            except FileNotFoundError:
                return self._send(404, {"error": "No data yet: the first collection is still running"})
            return self._send(200, body)
        if path == "/api/hub-assistant/catalog":
            return self._send(200, hub_assistant.catalog())
        if path.startswith("/mail/"):
            return self._mail_get(path)
        if path == "/status":
            try:
                state = json.loads((self.tracker_data / "state.json").read_text(encoding="utf-8"))
            except (FileNotFoundError, json.JSONDecodeError):
                state = {}
            state["busy"] = self.tracker_lock.locked()
            return self._send(200, state)
        self._send(404, "Not found", "text/plain")

    def _post(self):
        if not self._gate():
            return
        path = self.path.split("?")[0]
        if path == "/admin/refresh":
            if self.tracker_lock.locked():
                return self._send(409, {"message": "A refresh is already running."})
            threading.Thread(target=self.refresh, daemon=True).start()
            return self._send(202, {"message": "Refresh started. Reload the dashboard in a few minutes."})
        if path == "/admin/seed":
            return self._seed()
        if path == "/api/hub-assistant/run":
            return self._hub_assistant_run()
        if path.startswith("/mail/"):
            return self._mail_post(path)
        self._send(404, "Not found", "text/plain")

    # ----- the Email section (mail_api.py) -----
    def _query(self):
        from urllib.parse import parse_qs, urlsplit
        return {k: v[0] for k, v in parse_qs(urlsplit(self.path).query).items() if v}

    def _mail(self, fn):
        try:
            return self._send(200, fn())
        except mail_api.MailError as exc:
            return self._send(exc.status, {"detail": exc.detail})

    def _mail_get(self, path):
        q = self._query()
        if path == "/mail/status":
            return self._send(200, mail_api.status())
        if path == "/mail/folders":
            return self._mail(mail_api.folders)
        if path == "/mail/messages":
            return self._mail(lambda: mail_api.messages(q.get("folder", ""), q.get("cursor"), q.get("q"), q.get("unread") == "1"))
        if path == "/mail/thread":
            return self._mail(lambda: mail_api.thread(q.get("id", ""), q.get("conv")))
        if path == "/mail/body":
            return self._mail(lambda: mail_api.body(q.get("id", "")))
        if path == "/mail/signature":
            return self._mail(mail_api.signature)
        if path == "/mail/attachment":
            try:
                name, ctype, data = mail_api.attachment(q.get("m", ""), q.get("a", ""))
            except mail_api.MailError as exc:
                return self._send(exc.status, {"detail": exc.detail})
            from urllib.parse import quote
            return self._send(200, data, "application/octet-stream",
                              {"X-Attachment-Name": quote(name, safe=""), "X-Attachment-Type": quote(ctype, safe="")})
        self._send(404, "Not found", "text/plain")

    def _mail_post(self, path):
        length = int(self.headers.get("Content-Length") or 0)
        if not 0 < length <= 40 * 1024 * 1024:
            return self._send(400, {"detail": "Send a JSON body (up to 40 MB)."})
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return self._send(400, {"detail": "The body is not valid JSON."})
        if not isinstance(body, dict):
            return self._send(400, {"detail": "The body must be a JSON object."})
        mid = body.get("id", "")
        if path == "/mail/read":
            return self._mail(lambda: mail_api.set_read(body.get("ids") or mid, bool(body.get("isRead"))))
        if path == "/mail/flag":
            return self._mail(lambda: mail_api.set_flag(mid, bool(body.get("flagged"))))
        if path == "/mail/move":
            return self._mail(lambda: mail_api.move(mid, str(body.get("folder", ""))))
        if path == "/mail/reply":
            text = body.get("text")
            files = body.get("files") or []
            if not isinstance(text, str) or not text.strip() or len(text) > 50_000:
                return self._send(400, {"detail": "Write the reply (up to 50,000 characters)."})
            if not isinstance(files, list) or len(files) > 10 or not all(
                    isinstance(f, dict) and isinstance(f.get("contentBytes"), str) for f in files):
                return self._send(400, {"detail": "At most 10 files."})
            return self._mail(lambda: mail_api.reply(mid, mail_api.text_to_html(text), bool(body.get("replyAll")), files,
                                                     body.get("signature", True) is not False))
        if path == "/mail/signature/refresh":
            return self._mail(lambda: (mail_api.signature_refresh(), mail_api.signature())[1])
        self._send(404, "Not found", "text/plain")

    def _hub_assistant_run(self):
        """One read-only question tool for the hub's AI assistant. Errors come back as {"detail": ...}."""
        length = int(self.headers.get("Content-Length") or 0)
        if not 0 < length <= 64 * 1024:
            return self._send(400, {"detail": 'Send a JSON body (up to 64 KB): {"tool": "<name>", "input": {...}}.'})
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return self._send(400, {"detail": 'The body is not valid JSON. Send {"tool": "<name>", "input": {...}}.'})
        try:
            result = hub_assistant.run(body)
        except hub_assistant.ToolError as exc:
            return self._send(exc.status, {"detail": exc.detail})
        except Exception:
            log.exception("Hub assistant tool failed: %s", body.get("tool") if isinstance(body, dict) else None)
            return self._send(503, {"detail": "The Email tracker data could not be read just now; try again in a minute."})
        self._send(200, {"result": result})

    def _seed(self):
        """Add the laptop's permanent record (emails_master.jsonl). Existing emails are never replaced."""
        length = int(self.headers.get("Content-Length") or 0)
        if not 0 < length <= MAX_UPLOAD:
            return self._send(400, {"message": "Choose an emails_master.jsonl file (up to 100 MB)."})
        text = self.rfile.read(length).decode("utf-8", errors="replace")
        good, bad = [], 0
        for line in text.splitlines():
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                bad += 1
                continue
            if isinstance(row, dict) and row.get("mid") and row.get("received"):
                good.append(line)
            else:
                bad += 1
        if not good:
            return self._send(400, {"message": "No emails found in that file. Is it emails_master.jsonl?"})
        raw = self.tracker_data / "raw"
        raw.mkdir(parents=True, exist_ok=True)
        (raw / f"seed_{datetime.now(timezone.utc):%Y%m%d_%H%M%S}.jsonl").write_text("\n".join(good) + "\n", encoding="utf-8")
        threading.Thread(target=self.refresh, daemon=True).start()
        self._send(200, {"message": f"Received {len(good)} emails ({bad} lines skipped). The dashboard is being rebuilt; reload it in a minute."})


LOCAL_ONLY = False


def serve(lock, refresh, tracker_data, port=None, local_only=False):
    """Serve the dashboard. local_only binds to 127.0.0.1 (this computer only) and needs no password."""
    global LOCAL_ONLY
    LOCAL_ONLY = local_only
    if not isinstance(tracker_data, datastore.DataPath):   # a folder (otherwise the database)
        tracker_data = Path(tracker_data)
    Handler.tracker_lock, Handler.refresh, Handler.tracker_data = lock, staticmethod(refresh), tracker_data
    port = int(port or os.environ.get("PORT", "8080"))
    if not local_only and not os.environ.get("DASHBOARD_PASSWORD"):
        log.warning("DASHBOARD_PASSWORD is not set: the dashboard stays closed until it is")
    log.info("Dashboard on port %d", port)
    # BIND_HOST=127.0.0.1 when run behind the Niveshaay app, so only that app (on the same machine)
    # can reach it — never the network directly.
    host = "127.0.0.1" if local_only else os.environ.get("BIND_HOST", "0.0.0.0")
    ThreadingHTTPServer((host, port), Handler).serve_forever()
