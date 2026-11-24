"""Public business website enrichment.

Behaviour is deliberately transparent and polite:
- identifies itself with an honest User-Agent that includes a contact address
- obeys robots.txt (and its Crawl-delay), waits CRAWLER_MIN_DELAY_SECONDS between requests per host
- fetches only a handful of same-site pages (home, contact, about, team, services)
- never logs in, submits forms, solves CAPTCHAs or rotates identities

Only contact details *published* on the firm's own pages are extracted; emails are never guessed.
"""

import re
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime
from urllib import robotparser
from urllib.parse import urljoin, urlparse

import httpx
from bs4 import BeautifulSoup

from ..config import get_settings
from ..enums import Product
from ..services.normalization import find_arns, normalize_email, normalize_phone, registered_domain

LINK_HINTS = re.compile(r"contact|about|team|people|leadership|founder|services|products|offerings|mutual|pms|aif|"
                        r"wealth|invest|reach|get-in-touch|who-we-are|our-firm", re.I)
EMAIL_TEXT_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
EMAIL_JUNK = re.compile(r"(example\.|sentry|wixpress|\.png$|\.jpg$|\.jpeg$|\.gif$|\.webp$|\.svg$|domain\.com|email\.com|yourname|@2x)", re.I)
PHONE_TEXT_RE = re.compile(r"(?:\+91[\s-]?|0)?(?:[6-9]\d{4}[\s-]?\d{5}|\d{2,4}[\s-]\d{6,8})")

PRODUCT_PATTERNS: dict[Product, re.Pattern] = {
    Product.MUTUAL_FUNDS: re.compile(r"mutual funds?|\bSIP\b|systematic investment plan|AMFI", re.I),
    Product.PMS: re.compile(r"\bPMS\b|portfolio management services?", re.I),
    Product.AIF: re.compile(r"\bAIFs?\b|alternative investment funds?|category (?:I|II|III) AIF", re.I),
    Product.EQUITY_ADVISORY: re.compile(r"equity advisory|stock advisory|research analyst|investment advis(?:er|or|ory) registered|SEBI RIA|\bRIA\b", re.I),
    Product.BROKING: re.compile(r"stock ?brok(?:er|ing)|share brok(?:er|ing)|demat|trading account|sub[- ]broker|authori[sz]ed person", re.I),
    Product.INSURANCE: re.compile(r"\binsurance\b|\bIRDAI?\b|life cover|health cover|term plan", re.I),
}
MULTI_PRODUCT_HINT = re.compile(r"bonds?|fixed deposits?|\bNCDs?\b|\bFDs?\b|structured products?|unlisted shares|\bREITs?\b|estate planning", re.I)

DESIGNATIONS = [
    "Founder", "Co-Founder", "Managing Partner", "Managing Director", "Director", "Partner", "Proprietor", "Owner",
    "CEO", "Chief Executive Officer", "Principal", "Wealth Advisor", "Wealth Manager", "Head - Distribution",
    "Head of Distribution", "Head - Wealth", "Chief Investment Officer", "CIO", "Financial Planner",
    "Mutual Fund Distributor", "Independent Financial Advisor",
]
_DESIG_RE = "|".join(re.escape(d) for d in sorted(DESIGNATIONS, key=len, reverse=True))
# A name stays on one line (spaces only), so text from adjacent lines is never glued onto it.
_TITLE = r"(?:(?:Mr|Ms|Mrs|Dr|CA|CS|CFP)\.?[ ]+)"
_NAME = rf"{_TITLE}?[A-Z][a-z]+(?:[ ]+[A-Z]\.)?(?:[ ]+[A-Z][a-z]+){{1,2}}"
PERSON_RE = re.compile(rf"(?P<name>{_NAME})[ \t]*(?:[,\-–|:(]|\n)[ \t]*(?P<desig>{_DESIG_RE})\b"
                       rf"|(?P<desig2>{_DESIG_RE})[ \t]*(?:[,\-–|:]|\n)[ \t]*(?P<name2>{_NAME})")
# Words that show up in headings and buttons next to designations but are never part of a person's name.
NAME_STOPWORDS = {
    "about", "advisory", "advisor", "advisors", "and", "best", "book", "building", "call", "category", "client", "clients",
    "connect", "consultation", "contact", "distributor", "equity", "expert", "experience", "families", "family", "fees",
    "financial", "for", "free", "fund", "funds", "get", "guidance", "home", "india", "insurance", "investment", "investments",
    "led", "liability", "management", "meet", "message", "more", "mutual", "now", "our", "partner", "partners", "planning",
    "portfolio", "profile", "read", "retirement", "risk", "salaried", "schemes", "seasoned", "service", "services", "sip",
    "solutions", "tax", "team", "the", "top", "touch", "trusted", "upfront", "us", "view", "wealth", "welcome", "with",
    "works", "years", "your", "no", "capital", "finserv", "securities", "limited", "private", "llp", "at", "you",
    "business", "owner", "corporate", "login", "empowering", "precision", "investing", "chief", "executive", "officer",
    "director", "founder", "managing", "head", "principal", "proprietor", "register", "sign", "click", "here",
}


def plausible_person_name(name: str) -> bool:
    words = re.sub(rf"^{_TITLE}", "", name).replace(".", " ").split()
    return len(words) >= 2 and not any(w.lower() in NAME_STOPWORDS for w in words)


def extract_persons(text: str, limit: int = 10) -> list[tuple[str, str]]:
    found: list[tuple[str, str]] = []
    for m in PERSON_RE.finditer(text):
        name = (m.group("name") or m.group("name2") or "").strip()
        desig = (m.group("desig") or m.group("desig2") or "").strip()
        if plausible_person_name(name) and all(name != n for n, _ in found):
            found.append((name, desig))
            if len(found) >= limit:
                break
    return found


@dataclass
class WebsiteResult:
    start_url: str
    final_url: str | None = None
    reachable: bool = False
    blocked_by_robots: bool = False
    error: str | None = None
    pages: list[tuple[str, str]] = field(default_factory=list)  # (url, title)
    emails: dict[str, str] = field(default_factory=dict)  # email -> page url
    phones: dict[str, tuple[str, str]] = field(default_factory=dict)  # e164 -> (raw, page url)
    arns: dict[str, tuple[str, str]] = field(default_factory=dict)  # arn -> (snippet, page url)
    persons: list[tuple[str, str, str]] = field(default_factory=list)  # (name, designation, page url)
    product_evidence: dict[str, tuple[str, str]] = field(default_factory=dict)  # product -> (snippet, page url)
    copyright_year: int | None = None
    corpus: str = ""
    fetched_at: datetime = field(default_factory=datetime.utcnow)


def clean_text(s: str) -> str:
    """Drop lone surrogates and other characters that cannot be stored as UTF-8."""
    return s.encode("utf-8", "ignore").decode("utf-8")


def snippet_around(text: str, start: int, end: int, width: int = 120) -> str:
    s = max(0, start - width)
    return re.sub(r"\s+", " ", text[s:end + width]).strip()


def extract_from_html(html: str, page_url: str, result: WebsiteResult) -> list[str]:
    """Pure extraction from one page; returns candidate same-site links to follow."""
    soup = BeautifulSoup(clean_text(html), "lxml")
    for tag in soup(["script", "style", "noscript", "svg"]):
        tag.decompose()
    title = (soup.title.string or "").strip() if soup.title and soup.title.string else ""
    page_url = clean_text(page_url)
    result.pages.append((page_url, clean_text(title[:200])))
    text = clean_text(soup.get_text("\n", strip=True))
    result.corpus += f"\n\n[PAGE {page_url}]\n" + text[:6000]

    for a in soup.select('a[href^="mailto:"]'):
        e = normalize_email(a.get("href", ""))
        if e and not EMAIL_JUNK.search(e):
            result.emails.setdefault(e, page_url)
    for m in EMAIL_TEXT_RE.finditer(text):
        e = normalize_email(m.group(0))
        if e and not EMAIL_JUNK.search(e):
            result.emails.setdefault(e, page_url)

    for a in soup.select('a[href^="tel:"]'):
        raw = a.get("href", "")[4:]
        p = normalize_phone(raw)
        if p:
            result.phones.setdefault(p, (raw.strip(), page_url))
    for m in PHONE_TEXT_RE.finditer(text):
        p = normalize_phone(m.group(0))
        if p:
            result.phones.setdefault(p, (m.group(0).strip(), page_url))

    for arn in find_arns(text):
        idx = text.upper().find(arn.split("-")[1])
        result.arns.setdefault(arn, (snippet_around(text, max(idx, 0), max(idx, 0) + 10), page_url))

    for product, pat in PRODUCT_PATTERNS.items():
        m = pat.search(text)
        if m and product not in result.product_evidence:
            result.product_evidence[product] = (snippet_around(text, m.start(), m.end()), page_url)
    if Product.MULTI_PRODUCT not in result.product_evidence:
        m = MULTI_PRODUCT_HINT.search(text)
        if m and len([p for p in result.product_evidence if p != Product.MULTI_PRODUCT]) >= 2:
            result.product_evidence[Product.MULTI_PRODUCT] = (snippet_around(text, m.start(), m.end()), page_url)

    for name, desig in extract_persons(text):
        if not any(name == p[0] for p in result.persons) and len(result.persons) < 10:
            result.persons.append((name, desig, page_url))

    years = [int(y) for y in re.findall(r"(?:©|copyright)\s*(?:\d{4}\s*[-–]\s*)?(20\d{2})", text, re.I)]
    if years:
        result.copyright_year = max([result.copyright_year or 0, *years])

    base_domain = registered_domain(page_url)
    links = []
    for a in soup.find_all("a", href=True):
        href = clean_text(urljoin(page_url, a["href"]).split("#")[0])
        if urlparse(href).scheme not in ("http", "https") or registered_domain(href) != base_domain:
            continue
        if LINK_HINTS.search(href) or LINK_HINTS.search(a.get_text(" ", strip=True)):
            links.append(href)
    return links


class PoliteFetcher:
    """Shared across a job: robots cache + per-host rate limiting."""

    def __init__(self, client: httpx.Client | None = None):
        s = get_settings()
        self.ua = s.crawler_user_agent
        self.min_delay = s.crawler_min_delay_seconds
        self.client = client or httpx.Client(timeout=s.crawler_timeout_seconds, follow_redirects=True,
                                             headers={"User-Agent": self.ua, "Accept": "text/html,application/xhtml+xml"})
        self._robots: dict[str, robotparser.RobotFileParser | None] = {}
        self.robots_problem: dict[str, str] = {}  # origin -> why robots.txt could not be evaluated
        self._last: dict[str, float] = {}
        self._lock = threading.Lock()

    def _robots_for(self, url: str) -> robotparser.RobotFileParser | None:
        p = urlparse(url)
        origin = f"{p.scheme}://{p.netloc}"
        if origin not in self._robots:
            rp = robotparser.RobotFileParser()
            try:
                self._wait(p.netloc)
                r = self.client.get(origin + "/robots.txt")
                if r.status_code >= 500:
                    rp = None  # server error: be conservative, treat as disallowed
                    self.robots_problem[origin] = f"robots.txt returned HTTP {r.status_code}"
                elif r.status_code >= 400:
                    rp.parse([])  # no robots.txt: crawling allowed
                else:
                    rp.parse(r.text.splitlines())
            except httpx.HTTPError as e:
                rp = None
                self.robots_problem[origin] = f"site unreachable ({type(e).__name__})"
            self._robots[origin] = rp
        return self._robots[origin]

    def allowed(self, url: str) -> bool:
        rp = self._robots_for(url)
        return rp is not None and rp.can_fetch(self.ua, url)

    def _wait(self, host: str, delay: float | None = None) -> None:
        delay = max(self.min_delay, delay or 0.0)
        with self._lock:
            now = time.monotonic()
            last = self._last.get(host)
            slot = now if last is None else max(now, last + delay)
            self._last[host] = slot
        if slot > now:
            time.sleep(slot - now)

    def get(self, url: str) -> httpx.Response | None:
        host = urlparse(url).netloc
        rp = self._robots_for(url)
        crawl_delay = rp.crawl_delay(self.ua) if rp is not None else None
        self._wait(host, float(crawl_delay) if crawl_delay else None)
        r = self.client.get(url)
        ctype = r.headers.get("content-type", "")
        if r.status_code != 200 or "html" not in ctype or len(r.content) > 3_000_000:
            return None
        return r


def enrich_website(url: str, fetcher: PoliteFetcher, max_pages: int | None = None) -> WebsiteResult:
    max_pages = max_pages or get_settings().crawler_max_pages_per_site
    if not re.match(r"^https?://", url, re.I):
        url = "https://" + url
    result = WebsiteResult(start_url=url)
    try:
        if not fetcher.allowed(url):
            p = urlparse(url)
            problem = fetcher.robots_problem.get(f"{p.scheme}://{p.netloc}")
            if problem:
                result.error = f"Not crawled: {problem}"
            else:
                result.blocked_by_robots = True
                result.error = "Disallowed by robots.txt — not crawled"
            return result
        resp = fetcher.get(url)
        if resp is None:
            result.error = "Homepage not fetchable as HTML"
            return result
        result.reachable = True
        result.final_url = str(resp.url)
        queue = extract_from_html(resp.text, str(resp.url), result)
        visited = {str(resp.url).rstrip("/")}
        for link in queue:
            if len(result.pages) >= max_pages:
                break
            key = link.rstrip("/")
            if key in visited:
                continue
            visited.add(key)
            if not fetcher.allowed(link):
                continue
            r = fetcher.get(link)
            if r is not None:
                extract_from_html(r.text, str(r.url), result)
    except httpx.HTTPError as e:
        result.error = f"{type(e).__name__}: {e}"[:300]
    result.corpus = clean_text(result.corpus[:20000])
    return result
