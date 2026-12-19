"""The e-mail the AIF team gets when a lead is transferred to them (routers/journey.py, Transfer to AIF).

build() returns (subject, plain text, HTML). The HTML is a branded card in the CRM's colours (Niveshaay
green header, terra reason block, sand background) laid out with tables and inline styles so it looks the
same in Outlook, Gmail and phone mail apps. No pictures: nothing for a mail app to block. Every value from
the lead is escaped.
"""
from html import escape

GREEN, GREEN_SOFT, TERRA, TERRA_SOFT = "#456233", "#C3D8B4", "#AC4D3B", "#F9ECE7"
INK, BODY, MUTED, LINE, SAND, CREAM = "#24301D", "#4A4535", "#8B7C5A", "#F0E7CE", "#F8F2E2", "#FCF7EA"
FONT = "Arial, Helvetica, sans-serif"
TEMPERATURE = {"hot": (TERRA, TERRA_SOFT), "warm": ("#8C6410", "#FCF6E4"), "cold": ("#013F91", "#EAF1FB")}
DASH = "—"


def _v(x) -> str:
    return str(x).strip() if x is not None and str(x).strip() else ""


def _lines(s: str) -> str:
    """Escaped, with the typed line breaks kept."""
    return "<br>".join(escape(ln) for ln in s.replace("\r\n", "\n").split("\n"))


def details(client: dict) -> list:
    """[(label, value)] in the order shown; empty values are '' (shown as a dash)."""
    place = ", ".join(x for x in (_v(client.get("city")), _v(client.get("state"))) if x)
    return [
        ("Name", _v(client.get("name"))),
        ("Phone", _v(client.get("contact"))),
        ("E-mail", _v(client.get("email"))),
        ("City / state", place),
        ("Lead type", _v(client.get("lead_type"))),
        ("Temperature", _v(client.get("lead_temperature"))),
        ("Baskets", _v(client.get("category_interest"))),
        ("Background", _v(client.get("professional_background"))),
        ("Reference", _v(client.get("referred_by"))),
        ("Handled by", _v(client.get("handled_by"))),
    ]


def _when(at) -> str:
    return at.strftime("%d %b %Y, %I:%M %p") if at else ""


def build(client: dict, who: str, who_email: str, reason: str, history: list) -> tuple:
    """client: the lead row; who / who_email: the person transferring; reason: what they typed ('' = none);
    history: [(created_at, status, message, created_by)] newest first, the transfer entry itself left out."""
    name = _v(client.get("name")) or "lead"
    reason = _v(reason)
    rows = details(client)
    subject = f"Lead transferred to AIF: {name}"
    return subject, _text(name, who, reason, rows, history), _html(name, who, who_email, reason, rows, history)


def _text(name, who, reason, rows, history) -> str:
    out = [f"{who} has transferred this lead from the equity-basket CRM to the AIF team.", ""]
    if reason:
        out += ["Reason:", reason, ""]
    out += [f"{(label + ':'):<17}{value or DASH}" for label, value in rows]
    out += ["", "Recent history (newest first):"]
    for at, status, message, by in history:
        out.append(f"  • {_when(at)} — {status or 'Note'}{(': ' + message) if message else ''}{(' (' + by + ')') if by else ''}")
    if not history:
        out.append("  (none before the transfer)")
    out += ["", f"Reply to this e-mail to reach {who} directly.", "", "— Niveshaay CRM"]
    return "\n".join(out)


def _value_html(label: str, value: str) -> str:
    if not value:
        return f"<span style='color:{MUTED}'>{DASH}</span>"
    if label == "Phone":
        digits = "".join(ch for ch in value if ch.isdigit() or ch == "+")
        return f"<a href='tel:{escape(digits, quote=True)}' style='color:{GREEN};text-decoration:none'>{escape(value)}</a>"
    if label == "E-mail" and "@" in value:
        return f"<a href='mailto:{escape(value, quote=True)}' style='color:{GREEN};text-decoration:none'>{escape(value)}</a>"
    if label == "Temperature":
        fg, bg = TEMPERATURE.get(value.lower(), (BODY, SAND))
        return (f"<span style='display:inline-block;padding:2px 10px;border-radius:100px;background:{bg};color:{fg};"
                f"font-size:12px;font-weight:bold'>{escape(value)}</span>")
    return _lines(value)


def _html(name, who, who_email, reason, rows, history) -> str:
    detail_rows = "".join(
        f"<tr><td style='padding:9px 0;border-bottom:1px solid {LINE};width:34%;vertical-align:top;"
        f"font-size:13px;color:{MUTED}'>{escape(label)}</td>"
        f"<td style='padding:9px 0;border-bottom:1px solid {LINE};vertical-align:top;font-size:14px;color:{INK}'>"
        f"{_value_html(label, value)}</td></tr>"
        for label, value in rows)

    if history:
        items = "".join(
            f"<tr><td style='padding:10px 0;border-bottom:1px solid {LINE};vertical-align:top'>"
            f"<div style='font-size:12px;color:{MUTED}'>{escape(_when(at))}{(' · ' + escape(by)) if by else ''}</div>"
            f"<div style='font-size:14px;color:{INK};margin-top:3px'><b>{escape(status or 'Note')}</b>"
            f"{(': ' + _lines(message)) if message else ''}</div></td></tr>"
            for at, status, message, by in history)
    else:
        items = (f"<tr><td style='padding:10px 0;font-size:13px;color:{MUTED}'>"
                 f"No earlier history: the lead was transferred straight away.</td></tr>")

    reason_block = "" if not reason else (
        f"<table role='presentation' width='100%' cellpadding='0' cellspacing='0' style='margin:0 0 24px'>"
        f"<tr><td style='background:{TERRA_SOFT};border-left:4px solid {TERRA};border-radius:6px;padding:14px 18px'>"
        f"<div style='font-size:11px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:{TERRA}'>Reason</div>"
        f"<div style='font-size:14px;line-height:21px;color:{INK};margin-top:6px'>{_lines(reason)}</div>"
        f"</td></tr></table>")

    reply = "" if not who_email else (
        f"<table role='presentation' cellpadding='0' cellspacing='0' style='margin:26px 0 0'><tr>"
        f"<td style='background:{GREEN};border-radius:8px'>"
        f"<a href='mailto:{escape(who_email, quote=True)}?subject={escape('Re: ' + name, quote=True)}' "
        f"style='display:inline-block;padding:11px 22px;font-family:{FONT};font-size:14px;font-weight:bold;"
        f"color:{CREAM};text-decoration:none'>Reply to {escape(who)}</a></td></tr></table>"
        f"<p style='margin:10px 0 0;font-size:12px;color:{MUTED}'>Or just reply to this e-mail: it goes to {escape(who)}, "
        f"who is copied.</p>")

    section = (f"style='margin:0 0 6px;font-size:11px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;"
               f"color:{GREEN}'")
    return f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{escape(name)}</title></head>
<body style="margin:0;padding:0;background:{SAND}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:{SAND}">
<tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0"
 style="width:100%;max-width:600px;background:#FFFFFF;border:1px solid #E2D5B2;border-radius:12px;overflow:hidden;font-family:{FONT}">
<tr><td style="background:{GREEN};padding:20px 28px">
<div style="font-size:20px;font-weight:bold;letter-spacing:3px;color:{CREAM}">NIVESHAAY</div>
<div style="font-size:12px;color:{GREEN_SOFT};margin-top:4px">Equity-basket CRM &rarr; AIF team</div>
</td></tr>
<tr><td style="padding:28px">
<span style="display:inline-block;padding:3px 12px;border-radius:100px;background:{TERRA_SOFT};color:{TERRA};
font-size:11px;font-weight:bold;letter-spacing:1px;text-transform:uppercase">Lead transferred to AIF</span>
<h1 style="margin:14px 0 6px;font-size:24px;line-height:30px;color:{INK}">{escape(name)}</h1>
<p style="margin:0 0 22px;font-size:14px;line-height:21px;color:{BODY}">{escape(who)} has handed this lead over from the
equity-basket CRM to the AIF team.</p>
{reason_block}
<p {section}>Lead details</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 26px">{detail_rows}</table>
<p {section}>Recent history</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">{items}</table>
{reply}
</td></tr>
<tr><td style="background:{SAND};padding:14px 28px;font-size:12px;line-height:18px;color:{MUTED}">
Sent automatically by the Niveshaay CRM when a lead is transferred to the AIF team.
</td></tr>
</table>
</td></tr></table>
</body></html>"""
