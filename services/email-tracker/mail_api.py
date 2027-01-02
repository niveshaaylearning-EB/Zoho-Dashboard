"""The Email section's window into the mailbox (MAILBOX, research.smallcase@niveshaay.com).

Served by web.py under /mail/..., behind the engine's password, which only the Niveshaay app has
(it adds it server-side after checking who is signed in). Uses the mailbox sign-in the sorter and
the tracker already use (sorter.Mailbox): Microsoft Graph, signed in as the mailbox itself, with
Mail.ReadWrite and Mail.Send.

What it can do, and nothing else:
  folders()                  the folders the Email section shows, with unread and total counts
  messages(folder, ...)      one page of a folder (newest first), or a search in it
  thread(message_id)         every message of that email's conversation, oldest first
  body(message_id)           one message's full body (with the quoted history)
  attachment(msg, att)       one attachment's bytes
  set_read / set_flag / move
  reply(message_id, ...)     reply or reply all, with files: goes out from the mailbox, in the thread,
                             with the saved signature (the Outlook one, logo included) under the text
  signature() / signature_refresh()   the saved signature, and re-reading it from the latest sent email

The browser never sees a folder id, a Graph address or a "next page" link: folders are named by
key, and a next page is a random token kept here that stands for Graph's own link.
"""
import base64
import html
import json
import logging
import os
import re
import secrets
import threading
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import quote

import requests

import datastore
import sorter
from html.parser import HTMLParser

log = logging.getLogger("mail_api")

# The Email section's tabs, in order: key -> the folder's name in the mailbox.
FOLDERS = [
    ("inbox", "Inbox"),
    ("complaints", "Complaints"),
    ("queries", "Queries"),
    ("confirmation", "Confirmation pending"),
    ("subscription", "Subscription"),
    ("sent", "Sent Items"),
    ("drafts", "Drafts"),
    ("archive", "Archive"),
    ("junk", "Junk Email"),
    ("deleted", "Deleted Items"),
]
FOLDER_KEYS = {k for k, _ in FOLDERS}
PAGE_SIZE = 40
THREAD_MAX = 40
LIST_SELECT = ("id,conversationId,subject,from,toRecipients,ccRecipients,receivedDateTime,sentDateTime,"
               "bodyPreview,isRead,hasAttachments,flag,importance,isDraft,parentFolderId")
THREAD_SELECT = ("id,conversationId,subject,from,toRecipients,ccRecipients,replyTo,receivedDateTime,sentDateTime,"
                 "uniqueBody,bodyPreview,isRead,hasAttachments,flag,importance,isDraft,parentFolderId,internetMessageId")
ATT_SELECT = "id,name,contentType,size,isInline,microsoft.graph.fileAttachment/contentId"
HTML_PREFER = {"Prefer": 'outlook.body-content-type="html"'}

# Graph ids are base64url-like text; anything else is refused before it gets near a URL.
ID_RE = re.compile(r"^[A-Za-z0-9+/=_-]{16,512}$")
MAX_FILE = 25 * 1024 * 1024         # one attachment sent with a reply
MAX_FILES_TOTAL = 25 * 1024 * 1024  # all of a reply's attachments together
SIMPLE_UPLOAD = 2_900_000           # up to this size a file is attached in one request (Graph: 4 MB a request)
CHUNK = 320 * 1024 * 12             # upload-session chunks must be multiples of 320 KB

_lock = threading.Lock()
_mailbox = None
_folder_ids = {"at": 0.0, "ids": {}, "by_id": {}}
_cursors: "OrderedDict[str, tuple[float, str, str]]" = OrderedDict()   # token -> (expires, folder key, Graph link)
_att_cache: "OrderedDict[str, tuple[str, str, bytes]]" = OrderedDict()  # msg|att -> (name, type, bytes)
_att_cache_bytes = 0
ATT_CACHE_MAX = 40 * 1024 * 1024
ATT_CACHE_ITEM = 3 * 1024 * 1024


class MailError(Exception):
    def __init__(self, status, detail):
        super().__init__(detail)
        self.status = status
        self.detail = detail


def _mb():
    """The signed-in mailbox (made once; made again after a failed sign-in, in case someone signed in since)."""
    global _mailbox
    with _lock:
        if _mailbox is None:
            _mailbox = sorter.Mailbox()
        return _mailbox


def _call(method, path_or_url, **kw):
    global _mailbox
    mb = _mb()
    url = path_or_url if path_or_url.startswith("https://") else f"{mb.base}{path_or_url}"
    try:
        return mb._call(method, url, **kw)
    except sorter.NeedsLogin as exc:
        with _lock:
            _mailbox = None
        raise MailError(503, "The mailbox isn't signed in on the server. Sign in again with: python sorter.py --login --hub") from exc
    except requests.HTTPError as exc:
        code = exc.response.status_code if exc.response is not None else 0
        try:
            msg = exc.response.json().get("error", {}).get("message", "") if exc.response is not None else ""
        except ValueError:
            msg = ""
        if code == 404:
            raise MailError(404, "That email is no longer there (it was moved or deleted).") from exc
        if code in (401, 403):
            raise MailError(503, f"The mailbox refused this ({code}): {msg or 'no permission'}") from exc
        if code == 400:
            raise MailError(400, f"The mailbox could not do that: {msg or 'bad request'}") from exc
        raise MailError(502, f"The mailbox didn't answer properly ({code}). Try again in a moment.") from exc
    except requests.RequestException as exc:
        raise MailError(502, "The mailbox couldn't be reached. Try again in a moment.") from exc


def _id(value, what="email"):
    if not isinstance(value, str) or not ID_RE.match(value):
        raise MailError(400, f"Not a valid {what} id")
    return quote(value, safe="")


def _address():
    return _mb().address


# ---------- folders ----------

def _folders(force=False):
    if not force and time.time() - _folder_ids["at"] < 600 and _folder_ids["ids"]:
        return _folder_ids
    found = {}
    for url in ("/mailFolders", "/mailFolders/inbox/childFolders"):
        page = _call("GET", url, params={"$top": 100, "$select": "id,displayName,unreadItemCount,totalItemCount"})
        for f in page.get("value", []):
            found.setdefault(f["displayName"].strip().lower(), f)
    ids, by_id, counts = {}, {}, {}
    for key, name in FOLDERS:
        f = found.get(name.lower())
        if f:
            ids[key] = f["id"]
            by_id[f["id"]] = key
            counts[key] = (f.get("unreadItemCount", 0), f.get("totalItemCount", 0))
    _folder_ids.update(at=time.time(), ids=ids, by_id=by_id, counts=counts)
    return _folder_ids


def folders():
    f = _folders(force=True)
    return {
        "mailbox": _address(),
        "folders": [
            {"key": k, "name": n, "unread": f["counts"].get(k, (0, 0))[0], "total": f["counts"].get(k, (0, 0))[1]}
            for k, n in FOLDERS if k in f["ids"]
        ],
    }


def _folder_id(key):
    if key not in FOLDER_KEYS:
        raise MailError(400, "Unknown folder")
    fid = _folders()["ids"].get(key)
    if not fid:
        raise MailError(404, "That folder isn't in the mailbox")
    return fid


# ---------- shaping ----------

def _person(x):
    ea = (x or {}).get("emailAddress") or {}
    return {"name": (ea.get("name") or "").strip() or None, "address": (ea.get("address") or "").strip().lower() or None}


def _people(xs):
    return [p for p in (_person(x) for x in (xs or [])) if p["address"]]


def _counterpart(m, own):
    """The other side of an email: who sent it, or for our own emails whom it went to."""
    frm = _person(m.get("from"))
    if frm["address"] and frm["address"] != own:
        return frm
    to = _people(m.get("toRecipients")) + _people(m.get("ccRecipients"))
    return next((p for p in to if p["address"] != own), frm)


def _shape(m, own, by_id):
    return {
        "id": m["id"],
        "conversationId": m.get("conversationId"),
        "subject": m.get("subject") or "",
        "from": _person(m.get("from")),
        "to": _people(m.get("toRecipients")),
        "cc": _people(m.get("ccRecipients")),
        "counterpart": _counterpart(m, own),
        "at": m.get("receivedDateTime") or m.get("sentDateTime"),
        "preview": (m.get("bodyPreview") or "").strip()[:240],
        "isRead": bool(m.get("isRead")),
        "hasAttachments": bool(m.get("hasAttachments")),
        "flagged": ((m.get("flag") or {}).get("flagStatus") == "flagged"),
        "important": m.get("importance") == "high",
        "isDraft": bool(m.get("isDraft")),
        "folder": by_id.get(m.get("parentFolderId")),
        "fromUs": _person(m.get("from"))["address"] == own,
    }


def _cursor_put(folder, link):
    token = secrets.token_urlsafe(18)
    now = time.time()
    with _lock:
        _cursors[token] = (now + 3600, folder, link)
        while len(_cursors) > 3000:
            _cursors.popitem(last=False)
    return token


def _cursor_take(token, folder):
    with _lock:
        hit = _cursors.get(token)
    if not hit or hit[0] < time.time() or hit[1] != folder:
        raise MailError(410, "That page has expired. Reload the list.")
    return hit[2]


# ---------- reading ----------

def messages(folder, cursor=None, q=None, unread=False):
    fid = _folder_id(folder)
    own = _address()
    by_id = _folders()["by_id"]
    if cursor:
        page = _call("GET", _cursor_take(cursor, folder))
    else:
        params = {"$top": PAGE_SIZE, "$select": LIST_SELECT}
        q = (q or "").strip()
        if q:
            # Graph search: words in the sender, subject, body and attachments. Quotes would end the search text.
            params["$search"] = '"' + re.sub(r'["\\]', " ", q)[:120] + '"'
        elif unread:
            params["$filter"] = "receivedDateTime ge 1900-01-01T00:00:00Z and isRead eq false"
            params["$orderby"] = "receivedDateTime desc"
        else:
            params["$orderby"] = "receivedDateTime desc"
        page = _call("GET", f"/mailFolders/{quote(fid, safe='')}/messages", params=params)
    nxt = page.get("@odata.nextLink")
    if nxt and not nxt.startswith("https://graph.microsoft.com/"):
        nxt = None
    items = [_shape(m, own, by_id) for m in page.get("value", [])]
    if q and not cursor:
        items.sort(key=lambda m: m["at"] or "", reverse=True)
    return {"items": items, "next": _cursor_put(folder, nxt) if nxt else None}


def _attachments(message_id):
    page = _call("GET", f"/messages/{_id(message_id)}/attachments", params={"$select": ATT_SELECT})
    out = []
    for a in page.get("value", []):
        cid = (a.get("contentId") or "").strip().strip("<>") or None
        out.append({
            "id": a["id"],
            "name": a.get("name") or "attachment",
            "type": (a.get("contentType") or "application/octet-stream").lower(),
            "size": a.get("size") or 0,
            "inline": bool(a.get("isInline")),
            "contentId": cid,
            "kind": (a.get("@odata.type") or "").rsplit(".", 1)[-1],   # fileAttachment / itemAttachment / referenceAttachment
        })
    return out


def thread(message_id, conversation_id=None):
    own = _address()
    by_id = _folders()["by_id"]
    if conversation_id and ID_RE.match(conversation_id):
        conv = conversation_id      # the list already knows it: one call fewer
    else:
        first = _call("GET", f"/messages/{_id(message_id)}", params={"$select": "conversationId"})
        conv = first.get("conversationId") or ""
    if not ID_RE.match(conv):
        raise MailError(404, "That email's conversation can't be read")
    page = _call("GET", "/messages", params={
        "$filter": f"conversationId eq '{conv}'", "$select": THREAD_SELECT, "$top": THREAD_MAX,
    }, headers=HTML_PREFER)
    items = page.get("value", [])
    items.sort(key=lambda m: m.get("receivedDateTime") or m.get("sentDateTime") or "")
    # The sorter copies each client email from the Inbox into Queries or Complaints: the copies are
    # one email (same internetMessageId). Show it once, and keep every copy (to mark them all read).
    copies, unique = {}, []
    for m in items:
        key = m.get("internetMessageId") or m["id"]
        if key not in copies:
            copies[key] = []
            unique.append(m)
        copies[key].append({"id": m["id"], "folder": by_id.get(m.get("parentFolderId")), "isRead": bool(m.get("isRead"))})
    # Attachment details for every email that has some, side by side rather than one after another.
    need = [m["id"] for m in unique if m.get("hasAttachments")]
    atts = {}
    if need:
        with ThreadPoolExecutor(max_workers=min(6, len(need))) as pool:
            for mid, found in zip(need, pool.map(_attachments, need)):
                atts[mid] = found
    out = []
    for m in unique:
        shaped = _shape(m, own, by_id)
        shaped["copies"] = copies[m.get("internetMessageId") or m["id"]]
        shaped["isRead"] = all(c["isRead"] for c in shaped["copies"])
        shaped["replyTo"] = _people(m.get("replyTo"))
        ub = m.get("uniqueBody") or {}
        shaped["body"] = ub.get("content") or ""
        shaped["bodyType"] = (ub.get("contentType") or "html").lower()
        shaped["attachments"] = atts.get(m["id"], [])
        out.append(shaped)
    if not out:
        raise MailError(404, "That email is no longer there (it was moved or deleted).")
    return {"mailbox": own, "conversationId": conv, "subject": out[-1]["subject"] or out[0]["subject"], "messages": out,
            "more": bool(page.get("@odata.nextLink"))}


def body(message_id):
    """The whole body, quoted history included (the thread shows only each email's new part)."""
    m = _call("GET", f"/messages/{_id(message_id)}", params={"$select": "body"}, headers=HTML_PREFER)
    b = m.get("body") or {}
    return {"body": b.get("content") or "", "bodyType": (b.get("contentType") or "html").lower()}


def attachment(message_id, attachment_id):
    global _att_cache_bytes
    key = f"{message_id}|{attachment_id}"
    with _lock:
        hit = _att_cache.get(key)
        if hit:
            _att_cache.move_to_end(key)
            return hit
    meta = _call("GET", f"/messages/{_id(message_id)}/attachments/{_id(attachment_id, 'attachment')}",
                 params={"$select": "name,contentType,size"})
    mb = _mb()
    url = f"{mb.base}/messages/{_id(message_id)}/attachments/{_id(attachment_id, 'attachment')}/$value"
    try:
        r = mb.http.get(url, headers={"Authorization": f"Bearer {mb._token()}"}, timeout=120)
    except requests.RequestException as exc:
        raise MailError(502, "The attachment couldn't be fetched. Try again in a moment.") from exc
    if r.status_code == 404:
        raise MailError(404, "That attachment is no longer there.")
    if not r.ok:
        raise MailError(502, f"The attachment couldn't be fetched ({r.status_code}).")
    name = meta.get("name") or "attachment"
    ctype = (meta.get("contentType") or r.headers.get("Content-Type") or "application/octet-stream").split(";")[0].strip().lower()
    if (meta.get("@odata.type") or "").endswith("itemAttachment"):
        ctype, name = "message/rfc822", (name if name.lower().endswith(".eml") else f"{name}.eml")
    out = (name, ctype, r.content)
    if len(r.content) <= ATT_CACHE_ITEM:
        with _lock:
            _att_cache[key] = out
            _att_cache_bytes += len(r.content)
            while _att_cache_bytes > ATT_CACHE_MAX and _att_cache:
                _, (_, _, b) = _att_cache.popitem(last=False)
                _att_cache_bytes -= len(b)
    return out


# ---------- changing ----------

def set_read(message_ids, is_read):
    """One email, or all the copies of a thread's emails (at most 100)."""
    ids = message_ids if isinstance(message_ids, list) else [message_ids]
    if not ids or len(ids) > 100:
        raise MailError(400, "Give 1 to 100 email ids")
    for mid in ids:
        _call("PATCH", f"/messages/{_id(mid)}", json={"isRead": bool(is_read)})
    return {"ok": True}


def set_flag(message_id, flagged):
    _call("PATCH", f"/messages/{_id(message_id)}", json={"flag": {"flagStatus": "flagged" if flagged else "notFlagged"}})
    return {"ok": True}


def move(message_id, folder):
    moved = _call("POST", f"/messages/{_id(message_id)}/move", json={"destinationId": _folder_id(folder)})
    return {"ok": True, "id": moved.get("id")}


def _with_reply(draft_html, reply_html):
    """Our reply above the quoted email, as Outlook does it."""
    m = re.search(r"<body[^>]*>", draft_html, re.I)
    if m:
        return draft_html[: m.end()] + reply_html + draft_html[m.end():]
    return reply_html + draft_html


def _attach(draft_id, f):
    data = base64.b64decode(f["contentBytes"], validate=True)
    name = str(f.get("name") or "attachment")[:200]
    ctype = str(f.get("contentType") or "application/octet-stream")[:120]
    if len(data) <= SIMPLE_UPLOAD:
        _call("POST", f"/messages/{draft_id}/attachments", json={
            "@odata.type": "#microsoft.graph.fileAttachment", "name": name, "contentType": ctype,
            "contentBytes": base64.b64encode(data).decode("ascii"),
        })
        return
    # Bigger files go up in pieces (Graph's upload session; the link it gives needs no sign-in).
    session = _call("POST", f"/messages/{draft_id}/attachments/createUploadSession", json={
        "AttachmentItem": {"attachmentType": "file", "name": name, "size": len(data), "contentType": ctype},
    })
    upload = session.get("uploadUrl") or ""
    if not upload.startswith("https://"):
        raise MailError(502, "The mailbox didn't accept the file upload.")
    for start in range(0, len(data), CHUNK):
        piece = data[start:start + CHUNK]
        r = requests.put(upload, data=piece, timeout=120, headers={
            "Content-Length": str(len(piece)),
            "Content-Range": f"bytes {start}-{start + len(piece) - 1}/{len(data)}",
        })
        if r.status_code not in (200, 201, 202):
            raise MailError(502, f"The file {name} couldn't be uploaded ({r.status_code}).")


def reply(message_id, reply_html, reply_all=False, files=None, with_signature=True):
    files = files or []
    sig = _signature_saved() if with_signature else None
    if with_signature and sig is None:
        try:
            sig = signature_refresh(quiet=True)
        except MailError:
            sig = None      # no signature found: the reply still goes, without one
    if sig:
        reply_html = reply_html + sig["html"]
    total = 0
    for f in files:
        size = len(f.get("contentBytes") or "") * 3 // 4
        if size > MAX_FILE:
            raise MailError(400, f"{f.get('name')} is too big (at most 25 MB a file).")
        total += size
    if total > MAX_FILES_TOTAL:
        raise MailError(400, "The files together are too big (at most 25 MB).")
    action = "createReplyAll" if reply_all else "createReply"
    draft = _call("POST", f"/messages/{_id(message_id)}/{action}", json={}, headers=HTML_PREFER)
    draft_id = quote(draft["id"], safe="")
    sent = False
    try:
        current = (draft.get("body") or {}).get("content") or ""
        _call("PATCH", f"/messages/{draft_id}", json={"body": {"contentType": "html", "content": _with_reply(current, reply_html)}})
        for f in files:
            _attach(draft_id, f)
        for img in (sig or {}).get("images", []):
            # The signature's logo, as a picture inside the email (cid:), as Outlook sends it.
            _call("POST", f"/messages/{draft_id}/attachments", json={
                "@odata.type": "#microsoft.graph.fileAttachment", "name": img["name"], "contentType": img["type"],
                "contentBytes": img["b64"], "isInline": True, "contentId": img["contentId"],
            })
        _call("POST", f"/messages/{draft_id}/send", json={})
        sent = True
    finally:
        if not sent:
            try:
                _call("DELETE", f"/messages/{draft_id}")
            except MailError:
                log.warning("A reply that failed to send left a draft behind")
    to = _people(draft.get("toRecipients")) + _people(draft.get("ccRecipients"))
    return {"ok": True, "to": to}


def text_to_html(text):
    """Plain text typed in the Email section, as the HTML part of a reply."""
    paras = []
    for block in re.split(r"\n{2,}", text.strip()):
        paras.append("<p style=\"margin:0 0 12px 0\">" + html.escape(block).replace("\n", "<br>") + "</p>")
    return ('<div style="font-family:Calibri,Arial,Helvetica,sans-serif;font-size:11pt;color:#000000">'
            + "".join(paras) + "</div><br>")


def status():
    """Whether the mailbox can be read and replies sent (the sign-in's permissions)."""
    try:
        mb = _mb()
        token = mb._token()
        payload = token.split(".")[1]
        payload += "=" * (-len(payload) % 4)
        import json as _json
        scopes = set((_json.loads(base64.urlsafe_b64decode(payload)).get("scp") or "").split())
        return {"mailbox": mb.address, "signedIn": True, "canSend": "Mail.Send" in scopes or mb.app_only}
    except sorter.NeedsLogin:
        return {"mailbox": os.environ.get("MAILBOX", ""), "signedIn": False, "canSend": False}
    except Exception:
        log.exception("Mailbox status failed")
        return {"mailbox": os.environ.get("MAILBOX", ""), "signedIn": False, "canSend": False}


# ---------- the saved signature ----------

class _SignatureBlock(HTMLParser):
    """Finds Outlook's signature block (<div id="Signature">...</div>) in an email's HTML."""

    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.depth, self.start, self.end = 0, None, None

    def handle_starttag(self, tag, attrs):
        if self.start is None:
            if tag == "div" and dict(attrs).get("id") == "Signature":
                self.start, self.depth = self.getpos(), 1
        elif self.end is None and tag == "div":
            self.depth += 1

    def handle_endtag(self, tag):
        if self.start is not None and self.end is None and tag == "div":
            self.depth -= 1
            if self.depth == 0:
                self.end = self.getpos()


def _offset(text, pos):
    line, col = pos
    return sum(len(l) + 1 for l in text.split("\n")[: line - 1]) + col


def _extract_signature(body_html):
    finder = _SignatureBlock()
    try:
        finder.feed(body_html)
    except Exception:
        return None
    if not finder.end:
        return None
    start = _offset(body_html, finder.start)
    end = body_html.index(">", _offset(body_html, finder.end)) + 1
    block = body_html[start:end]
    # Nothing active, whatever the sent email held.
    block = re.sub(r"(?is)<(script|style|iframe|object|embed|form)\b.*?</\1\s*>", "", block)
    block = re.sub(r"(?i)\son\w+\s*=\s*(\"[^\"]*\"|'[^']*'|[^\s>]+)", "", block)
    return block


def _sig_path():
    return datastore.data_root() / "email" / "signature.json"


def _signature_saved():
    try:
        return json.loads(_sig_path().read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        return None


def signature_refresh(quiet=False):
    """Read the signature from the latest sent email that has one (Outlook's block, with its logo)."""
    page = _call("GET", "/mailFolders/sentitems/messages",
                 params={"$top": 15, "$orderby": "sentDateTime desc", "$select": "id,body,sentDateTime"}, headers=HTML_PREFER)
    for m in page.get("value", []):
        block = _extract_signature((m.get("body") or {}).get("content") or "")
        if not block:
            continue
        cids = {c.lower() for c in re.findall(r"cid:([^\"'\s>)]+)", block, re.I)}
        images = []
        if cids:
            for a in _attachments(m["id"]):
                if a["contentId"] and a["contentId"].lower() in cids and a["size"] <= 300_000:
                    _, ctype, data = attachment(m["id"], a["id"])
                    images.append({"name": a["name"], "type": ctype, "contentId": a["contentId"],
                                   "b64": base64.b64encode(data).decode("ascii")})
        sig = {"html": "<br>" + block, "images": images, "from": m.get("sentDateTime"),
               "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
        path = _sig_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        datastore.write_atomic(path, json.dumps(sig))
        return sig
    if quiet:
        return None
    raise MailError(404, "None of the latest sent emails has an Outlook signature to copy.")


def signature():
    """The saved signature for showing in the page: its logo inline (data:), no cid."""
    sig = _signature_saved() or signature_refresh(quiet=True)
    if not sig:
        return {"html": "", "from": None, "updatedAt": None}
    preview = sig["html"]
    for img in sig.get("images", []):
        preview = re.sub(re.escape("cid:" + img["contentId"]), f"data:{img['type']};base64,{img['b64']}", preview, flags=re.I)
    return {"html": preview, "from": sig.get("from"), "updatedAt": sig.get("updatedAt")}
