"""Excel exports (openpyxl): one quiet, consistent look for every file the CRM hands out.

    sheet = Sheet("Leads", rows, [Col("Name", "name", 24), Col("Added on", "created_at", 12, "date"), ...])
    data = build_workbook([sheet], info=[("Exported on", datetime.now()), ("Filters", "Temperature: Hot")])
    return xlsx_response(data, "Niveshaay-CRM-Leads-2026-12-01.xlsx")

Every table sheet gets: a bold white-on-indigo header row that stays frozen and carries filter
buttons, fitted column widths, zebra rows with a hairline between them, real date cells (so Excel
sorts and filters them properly), wrapped text for notes, and a little colour only where it helps
scanning: Status, Temperature, today's or overdue dates. Nothing else, so the file stays light."""
import io
import re
from dataclasses import dataclass
from datetime import date, datetime
from typing import Callable, Optional

from fastapi.responses import Response
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

INDIGO = "4F46E5"
HEADER_FONT = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
HEADER_FILL = PatternFill("solid", fgColor=INDIGO)
BODY_FONT = Font(name="Calibri", size=10, color="1E293B")
MUTED_FONT = Font(name="Calibri", size=10, color="64748B")
TITLE_FONT = Font(name="Calibri", size=11, bold=True, color=INDIGO)
ZEBRA = PatternFill("solid", fgColor="F8FAFC")
ROW_BORDER = Border(bottom=Side(style="thin", color="E2E8F0"))
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

# Tints that match the CRM's pills: (background, text).
TONES = {
    "green": ("DCFCE7", "166534"), "grey": ("F1F5F9", "64748B"), "amber": ("FEF3C7", "92400E"), "sky": ("E0F2FE", "075985"),
    "rose": ("FFE4E6", "9F1239"), "indigo": ("E0E7FF", "3730A3"), "teal": ("CCFBF1", "115E59"),
}
STATUS_TONE = {"Subscribed": "green", "Not Interested": "grey", "Transferred to AIF": "indigo", "Interested": "sky", "Call Back": "indigo", "Revived": "teal",
               "NPC": "amber", "Switch Off": "amber", "Not Reachable": "amber", "Busy": "amber"}
STATUS_LABEL = {"Subscribed": "Confirmed"}
TEMP_TONE = {"Hot": "rose", "Warm": "amber", "Cold": "sky"}
MODE_LABEL = {"Call": "Phone call", "Online": "Online", "In-Person": "In person"}


@dataclass
class Col:
    header: str
    key: str
    width: int = 16
    kind: str = "text"                      # text | wrap | date | datetime | int | pct | phone | status | temp
    get: Optional[Callable] = None          # value getter(row) instead of row[key]
    tone: Optional[Callable] = None         # tone name for this cell, e.g. "amber" when a follow-up is overdue


@dataclass
class Sheet:
    title: str
    rows: list
    columns: list


# ----------------------------------------------------------------------------- value helpers
def as_date(v) -> Optional[date]:
    if v in (None, ""):
        return None
    if isinstance(v, datetime):
        return v.date()
    if isinstance(v, date):
        return v
    try:
        return datetime.strptime(str(v)[:10], "%Y-%m-%d").date()
    except ValueError:
        return None


def as_datetime(v) -> Optional[datetime]:
    if v in (None, ""):
        return None
    if isinstance(v, datetime):
        return v.replace(tzinfo=None)
    if isinstance(v, date):
        return datetime(v.year, v.month, v.day)
    s = str(v).replace("T", " ")
    for fmt in ("%Y-%m-%d %H:%M:%S.%f", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            return datetime.strptime(s[:26], fmt)
        except ValueError:
            continue
    return None


def fmt_phone(v) -> str:
    """'918320089731' / '08320089731' / '8320089731' -> '83200 89731'; anything else unchanged."""
    d = re.sub(r"\D", "", str(v or ""))
    if len(d) == 11 and d.startswith("0"):
        d = d[1:]
    if len(d) == 12 and d.startswith("91"):
        d = d[2:]
    return f"{d[:5]} {d[5:]}" if len(d) == 10 else str(v or "")


def slot_12h(slot) -> str:
    """'14:30' -> '2:30 PM'."""
    if not slot:
        return ""
    try:
        h, m = (int(x) for x in str(slot).split(":")[:2])
    except ValueError:
        return str(slot)
    return f"{h % 12 or 12}:{m:02d} {'AM' if h < 12 else 'PM'}"


def mode_label(mode) -> str:
    return MODE_LABEL.get(mode or "Call", mode or "")


def describe_filters(pairs) -> str:
    """[("Temperature", "Hot,Warm"), ("City", None)] -> 'Temperature: Hot, Warm' (or 'None')."""
    parts = []
    for label, value in pairs:
        if value in (None, "", []):
            continue
        if isinstance(value, (list, tuple)):
            value = ", ".join(str(v) for v in value)
        parts.append(f"{label}: {str(value).replace(',', ', ')}")
    return "; ".join(parts) or "None"


def stamp() -> str:
    return datetime.now().strftime("%Y-%m-%d")


def slug(s) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "-", str(s or "")).strip("-")[:40] or "lead"


# ----------------------------------------------------------------------------- writers
def _tint(cell, tone: str) -> None:
    bg, fg = TONES[tone]
    cell.fill = PatternFill("solid", fgColor=bg)
    cell.font = Font(name="Calibri", size=10, color=fg)


def _write_table(wb: Workbook, sheet: Sheet, first: bool):
    ws = wb.active if first else wb.create_sheet()
    ws.title = sheet.title[:31]
    ws.sheet_view.showGridLines = False
    cols = sheet.columns
    for j, col in enumerate(cols, start=1):
        c = ws.cell(row=1, column=j, value=col.header)
        c.font, c.fill = HEADER_FONT, HEADER_FILL
        c.alignment = Alignment(vertical="center")
        ws.column_dimensions[get_column_letter(j)].width = col.width
    ws.row_dimensions[1].height = 22
    for i, row in enumerate(sheet.rows, start=2):
        for j, col in enumerate(cols, start=1):
            raw = col.get(row) if col.get else row.get(col.key)
            cell = ws.cell(row=i, column=j)
            cell.font, cell.border = BODY_FONT, ROW_BORDER
            cell.alignment = Alignment(vertical="top", wrap_text=(col.kind == "wrap"))
            if i % 2 == 0:
                cell.fill = ZEBRA
            if col.kind == "date":
                cell.value = as_date(raw)
                cell.number_format = "DD-MMM-YYYY"
            elif col.kind == "datetime":
                cell.value = as_datetime(raw)
                cell.number_format = "DD-MMM-YYYY HH:MM"
            elif col.kind == "int":
                cell.value = int(raw) if raw not in (None, "") else None
                cell.alignment = Alignment(vertical="top", horizontal="right")
            elif col.kind == "pct":
                cell.value = float(raw) if raw not in (None, "") else None
                cell.number_format = '0.0"%"'
                cell.alignment = Alignment(vertical="top", horizontal="right")
            elif col.kind == "phone":
                cell.value = fmt_phone(raw)
            elif col.kind == "status":
                cell.value = STATUS_LABEL.get(raw, raw) or ""
                if raw in STATUS_TONE:
                    _tint(cell, STATUS_TONE[raw])
            elif col.kind == "temp":
                cell.value = raw or ""
                if raw in TEMP_TONE:
                    _tint(cell, TEMP_TONE[raw])
            else:
                cell.value = raw if isinstance(raw, (int, float)) else ("" if raw is None else str(raw))
            tone = col.tone(row) if col.tone else None
            if tone:
                _tint(cell, tone)
    last_col = get_column_letter(len(cols))
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = f"A1:{last_col}{max(2, len(sheet.rows) + 1)}"
    return ws


def _write_pairs(wb: Workbook, title: str, sections, first: bool):
    """Label / value sheet in sections ("Pipeline", [("Total leads", 684), ...]) for summaries."""
    ws = wb.active if first else wb.create_sheet()
    ws.title = title[:31]
    ws.sheet_view.showGridLines = False
    ws.column_dimensions["A"].width = 30
    ws.column_dimensions["B"].width = 62
    r = 1
    for sec_title, pairs in sections:
        ws.cell(row=r, column=1, value=sec_title).font = TITLE_FONT
        r += 1
        for label, value in pairs:
            a, b = ws.cell(row=r, column=1, value=label), ws.cell(row=r, column=2)
            a.font, a.alignment, a.border = MUTED_FONT, Alignment(vertical="top"), ROW_BORDER
            b.font, b.alignment, b.border = BODY_FONT, Alignment(vertical="top", wrap_text=True), ROW_BORDER
            if isinstance(value, datetime):
                b.value, b.number_format = value, "DD-MMM-YYYY HH:MM"
            elif isinstance(value, date):
                b.value, b.number_format = value, "DD-MMM-YYYY"
            elif isinstance(value, (int, float)):
                b.value, b.alignment = value, Alignment(vertical="top", horizontal="left")
            else:
                b.value = "" if value is None else str(value)
            r += 1
        r += 1
    return ws


def build_workbook(parts: list, info: Optional[list] = None) -> bytes:
    """parts: Sheet objects and ("pairs", title, sections) tuples, in sheet order. info: label / value
    pairs for a final 'Export info' sheet (when, who, which filters)."""
    wb = Workbook()
    first = True
    for p in parts:
        if isinstance(p, Sheet):
            _write_table(wb, p, first)
        else:
            _write_pairs(wb, p[1], p[2], first)
        first = False
    if info:
        _write_pairs(wb, "Export info", [("About this file", info)], first)
    wb.properties.creator = "Niveshaay CRM"
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def xlsx_response(data: bytes, filename: str) -> Response:
    return Response(content=data, media_type=XLSX,
                    headers={"Content-Disposition": f'attachment; filename="{filename}"',
                             "Access-Control-Expose-Headers": "Content-Disposition"})
