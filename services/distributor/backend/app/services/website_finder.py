"""Find a distributor firm's own website without a search engine (free): guess its web address from its
registered name, and accept a site only when the site itself proves it is that firm.

Why guessing: the AMFI directory gives only name, ARN, PIN and city, and no search API is configured
(they are paid). Many small Indian distribution firms use their name as their domain
("Uniwealth Investment Services" -> uniwealth.in / uniwealthinvestment.com).

A guessed site is accepted only if its homepage shows
  - one of the firm's own ARNs, or
  - the firm's full name (without Pvt Ltd etc.) together with mutual-fund distribution wording,
and is not a parked "domain for sale" page. Anything weaker is rejected: emailing the wrong company is
worse than finding nothing. Individuals (registered in their own name) are skipped; they rarely have a
site and their name is no safe guide to one.

Fetching uses the polite crawler (robots.txt, honest User-Agent, per-host delay). No paid service and no
Claude call is made.
"""

from __future__ import annotations

import re
import socket
from concurrent.futures import ThreadPoolExecutor

from ..connectors.website import PoliteFetcher, WebsiteResult, enrich_website

LEGAL = {"pvt", "private", "ltd", "limited", "llp", "the", "and", "co", "company", "corp", "corporation", "inc", "opc", "huf",
         "india", "of", "m/s", "ms"}
# Words that describe the business rather than name it: dropped one by one to make shorter guesses.
GENERIC = {"services", "service", "financial", "finance", "finserv", "finserve", "investment", "investments", "invest",
           "wealth", "management", "advisors", "advisory", "advisers", "consultants", "consultancy", "securities", "capital",
           "solutions", "associates", "distributors", "distribution", "planners", "partners", "ventures", "enterprises",
           "group", "global", "fund", "funds", "mutual", "money", "markets", "broking", "stock", "assets", "asset"}
TLDS = ("com", "in", "co.in")
PARKED = re.compile(r"domain (?:name )?(?:is )?for sale|buy this domain|this domain (?:may be|is) for sale|parked (?:free|domain)|"
                    r"godaddy|sedo|hugedomains|dan\.com|afternic|domain has expired|account suspended|coming soon|under construction",
                    re.I)
MF_SIGNAL = re.compile(r"mutual funds?|\bamfi\b|\barn\b|\bsips?\b|distributors?|\bsebi\b|\bnism\b")
MAX_GUESSES = 12
HUF = re.compile(r"\bhuf\b", re.I)  # a family account: an individual's, not a firm's


def _words(name: str) -> list[str]:
    name = re.sub(r"&", " and ", name.lower())
    return [w for w in re.split(r"[^a-z0-9]+", name) if w]


def core_words(name: str) -> list[str]:
    """The name without legal suffixes: 'Prime Gold Wealth Management Services Pvt Ltd' -> prime gold wealth management services."""
    return [w for w in _words(name) if w not in LEGAL]


def candidate_domains(name: str) -> list[str]:
    """Likely web addresses, most specific first."""
    words = core_words(name)
    if not words:
        return []
    stems: list[str] = []

    def add(ws: list[str]) -> None:
        s = "".join(ws)
        if len(s) >= 4 and s not in stems:
            stems.append(s)

    add(words)
    trimmed = list(words)
    while len(trimmed) > 1 and trimmed[-1] in GENERIC:  # drop trailing generic words one at a time
        trimmed = trimmed[:-1]
        add(trimmed)
    distinctive = [w for w in words if w not in GENERIC]
    if distinctive and distinctive != words:
        add(distinctive)
        if len(distinctive) > 1:
            add(distinctive[:1] + [w for w in words if w in GENERIC][:1])  # 'uniwealth' + 'investment'
    out = [f"{s}.{tld}" for s in stems for tld in TLDS]
    return out[:MAX_GUESSES]


def resolves(domain: str) -> bool:
    try:
        socket.getaddrinfo(domain, 443, proto=socket.IPPROTO_TCP)
        return True
    except (OSError, UnicodeError):
        return False


def resolving(domains: list[str]) -> list[str]:
    """The guesses that exist at all (a DNS lookup each, in parallel; nothing is fetched)."""
    if not domains:
        return []
    with ThreadPoolExecutor(max_workers=min(8, len(domains))) as pool:
        ok = list(pool.map(resolves, domains))
    return [d for d, good in zip(domains, ok) if good]


def _plain(text: str) -> str:
    return " " + " ".join(_words(text)) + " "


def proof(result: WebsiteResult, name: str, arns: list[str]) -> str | None:
    """Why this site is the firm's own (None = not proven)."""
    if not result.reachable:
        return None
    text = result.corpus or ""
    if PARKED.search(text[:5000]) and not result.arns:
        return None
    own = {a.upper() for a in arns}
    found = {a.upper() for a in result.arns}
    if own & found:
        return f"shows the firm's ARN {sorted(own & found)[0]}"
    words = core_words(name)
    if not words:
        return None
    if len(words) == 1 and len(words[0]) < 6:
        return None  # one short word ('Ethix', 'Vestbox') matches too many unrelated sites without an ARN
    plain, phrase = _plain(text), f" {' '.join(words)} "
    if phrase in plain and MF_SIGNAL.search(plain.replace(phrase, " ")):  # the wording must be more than the name
        return "shows the firm's name and mutual-fund distribution wording"
    return None


def find_website(name: str, arns: list[str], fetcher: PoliteFetcher) -> tuple[str, str, list[str]] | None:
    """(site url, why it is the firm's, guesses tried) or None."""
    guesses = candidate_domains(name)
    for domain in resolving(guesses):
        home = enrich_website(f"https://{domain}", fetcher, max_pages=1)  # the homepage only, to decide
        if not home.reachable:
            home = enrich_website(f"http://{domain}", fetcher, max_pages=1)
        why = proof(home, name, arns)
        if why:
            return home.final_url or f"https://{domain}", why, guesses
    return None
