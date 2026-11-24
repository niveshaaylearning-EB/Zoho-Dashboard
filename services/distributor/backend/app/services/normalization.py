import re
from urllib.parse import urlparse

import phonenumbers
import tldextract

_extract = tldextract.TLDExtract(suffix_list_urls=())  # use bundled snapshot; no network fetch

LEGAL_SUFFIXES = [
    "private limited", "pvt ltd", "pvt. ltd", "pvt", "limited", "ltd", "llp", "l.l.p", "opc",
    "and co", "& co", "co.", "inc", "corporation", "corp", "company",
]
_SUFFIX_RE = re.compile(r"\b(" + "|".join(re.escape(s) for s in LEGAL_SUFFIXES) + r")\b\.?", re.I)

# Domains that are directories/social platforms/free mail, never a firm's own identity.
NON_IDENTITY_DOMAINS = {
    "google.com", "goo.gl", "facebook.com", "instagram.com", "linkedin.com", "twitter.com", "x.com",
    "youtube.com", "justdial.com", "indiamart.com", "sulekha.com", "wa.me", "whatsapp.com",
    "blogspot.com", "wordpress.com", "wixsite.com", "business.site", "sites.google.com",
    "gmail.com", "yahoo.com", "yahoo.co.in", "rediffmail.com", "hotmail.com", "outlook.com",
    "amfiindia.com", "bseindia.com", "nseindia.com", "sebi.gov.in", "linktr.ee",
}
SHARED_ZONES = {"bank.in", "fin.in"}
FREE_MAIL_DOMAINS = {"gmail.com", "yahoo.com", "yahoo.co.in", "rediffmail.com", "hotmail.com", "outlook.com", "live.com", "icloud.com"}


def normalize_name(name: str | None) -> str:
    if not name:
        return ""
    s = name.lower().replace("&", " and ")
    s = _SUFFIX_RE.sub(" ", s)
    s = re.sub(r"[^a-z0-9 ]+", " ", s)
    s = re.sub(r"\bm s\b|\bmessrs\b|\bthe\b", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def normalize_address(addr: str | None) -> str:
    if not addr:
        return ""
    s = addr.lower()
    s = re.sub(r"[^a-z0-9 ]+", " ", s)
    s = re.sub(r"\b(road|rd)\b", "rd", s)
    s = re.sub(r"\b(floor|flr)\b", "flr", s)
    return re.sub(r"\s+", " ", s).strip()


def normalize_url(url: str | None) -> str | None:
    if not url:
        return None
    url = url.strip()
    if not re.match(r"^https?://", url, re.I):
        url = "https://" + url
    p = urlparse(url)
    if not p.netloc:
        return None
    return f"{p.scheme.lower()}://{p.netloc.lower()}{p.path or '/'}".rstrip("/") or None


def registered_domain(url_or_host: str | None) -> str | None:
    if not url_or_host:
        return None
    host = urlparse(url_or_host).netloc if "://" in url_or_host else url_or_host
    ext = _extract(host.lower())
    if not ext.domain or not ext.suffix:
        return None
    reg = f"{ext.domain}.{ext.suffix}"
    # RBI-mandated shared zones (hdfc.bank.in, xyz.fin.in): the institution is the label below the zone.
    if reg in SHARED_ZONES and ext.subdomain:
        return f"{ext.subdomain.split('.')[-1]}.{reg}"
    return reg


def identity_domain(url: str | None) -> str | None:
    """Domain usable as an organization identifier, or None for directories/social/free-mail hosts."""
    d = registered_domain(url)
    if not d or d in NON_IDENTITY_DOMAINS:
        return None
    return d


def normalize_phone(raw: str | None) -> str | None:
    """Return E.164 for a valid Indian (or explicitly international) number, else None."""
    if not raw:
        return None
    try:
        num = phonenumbers.parse(raw, "IN")
    except phonenumbers.NumberParseException:
        return None
    if not phonenumbers.is_valid_number(num):
        return None
    national = str(num.national_number)
    if len(set(national)) <= 2 or national in ("1234567890", "9876543210"):  # placeholders like 9999999999
        return None
    return phonenumbers.format_number(num, phonenumbers.PhoneNumberFormat.E164)


def phone_kind(e164: str) -> str:
    num = phonenumbers.parse(e164, None)
    t = phonenumbers.number_type(num)
    if t == phonenumbers.PhoneNumberType.MOBILE:
        return "mobile"
    if t == phonenumbers.PhoneNumberType.FIXED_LINE:
        return "landline"
    return "other"


EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$")


def normalize_email(raw: str | None) -> str | None:
    if not raw:
        return None
    e = raw.strip().strip(".,;:()<>[]").lower()
    if e.startswith("mailto:"):
        e = e[7:].split("?")[0]
    return e if EMAIL_RE.match(e) else None


ARN_RE = re.compile(r"\bARN\s*(?:[-:#.]|no\.?|number)?\s*[-:#.]?\s*(\d{3,7})\b", re.I)


def normalize_arn(raw: str | int | None) -> str | None:
    """Canonical 'ARN-<digits>' (or 'ARN-OD<digits>' for overseas distributors) from 'ARN-12345', 'arn 12345', '12345'."""
    if raw is None:
        return None
    s = str(raw).strip().upper()
    if s.endswith(".0"):
        s = s[:-2]
    s = re.sub(r"^ARN\s*(?:NO\.?|NUMBER)?\s*[-:#.]?\s*", "", s)
    if m := re.fullmatch(r"OD\s*-?\s*(\d{3,7})", s):  # overseas distributor ARNs, e.g. ARN-OD314519
        return f"ARN-OD{m.group(1)}"
    if re.fullmatch(r"\d{1,7}", s) and int(s) > 0:
        return f"ARN-{int(s)}"
    return None


def find_arns(text: str) -> list[str]:
    seen: list[str] = []
    for m in ARN_RE.finditer(text or ""):
        arn = f"ARN-{int(m.group(1))}"
        if arn not in seen:
            seen.append(arn)
    return seen


PINCODE_RE = re.compile(r"\b([1-9]\d{2}\s?\d{3})\b")


def extract_pincode(address: str | None) -> str | None:
    if not address:
        return None
    m = PINCODE_RE.search(address)
    return m.group(1).replace(" ", "") if m else None


COMPANY_MARKERS = re.compile(
    r"\b(pvt|private|ltd|limited|llp|capital|wealth|financial|finance|finserv|invest|investments|"
    r"advisors|advisory|services|securities|associates|consultants|management|partners|ventures|"
    r"solutions|corporation|company|enterprises|group|asset)\b|&",
    re.I,
)


def guess_holder_type(name: str) -> str:
    return "non_individual" if COMPANY_MARKERS.search(name or "") else "individual"


def parse_date(value) -> "date | None":
    """Dates from registries: ISO (YYYY-MM-DD ...) is year-first; anything else (01-04-2027, 01-Apr-2027) is day-first."""
    import pandas as pd

    if value is None or (isinstance(value, float) and pd.isna(value)):
        return None
    if hasattr(value, "date") and not isinstance(value, str):
        return value.date()
    s = str(value).strip()
    if not s:
        return None
    d = pd.to_datetime(s, errors="coerce", dayfirst=not re.match(r"^\d{4}-\d{1,2}-\d{1,2}", s))
    return None if pd.isna(d) else d.date()
