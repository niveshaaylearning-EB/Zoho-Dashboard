"""Relevant people at a distributor firm, from LinkedIn via Apify, judged by Claude.

Two paid Apify steps, both bounded (connectors/apify_linkedin.py):
1. find the firm's LinkedIn company page: a name search, then Claude (with title/name/city/website
   signals computed here) decides which page, if any, is the firm. Accepted automatically only when
   the evidence is strong; otherwise the close matches are kept for a person to choose, and no
   people are fetched for a page nobody is sure about;
2. fetch people at that page whose CURRENT title falls in the chosen role groups. Each person must
   currently work at that very company (LinkedIn company id) or is dropped. Claude then grades
   each one from their title, tenure and city only (never their name): role group, relevance for a
   distribution partnership, who to approach first, and why.

When Claude isn't available (no key, shared AI budget used up, an API error) the title rules below
do the same jobs, more bluntly. Only name, title, profile link and city are stored. Each person is a
business contact (source linkedin_apify, the profile as its source page) with field-level evidence.
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from difflib import SequenceMatcher
from typing import Callable, Literal

import anthropic
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..config import get_settings
from ..connectors.apify_linkedin import ApifyError, ApifyLinkedIn
from ..enums import SourceKey
from ..models import Organization
from . import arn_verification, contact_verification, review, scoring, shared_budget, usage
from .ingest import add_evidence, upsert_contact
from .normalization import guess_holder_type, normalize_name

log = logging.getLogger(__name__)

# Called right before each Apify run and Claude call (which take seconds to minutes): the caller commits there,
# so no database connection or row lock is held while waiting (a job: ctx.idle; a request: db.commit).
Idle = Callable[[], None] | None


def _pause(db: Session, org: Organization, idle: Idle) -> None:
    """Commit before a slow call and let the firm be read afresh after it (someone may change it meanwhile)."""
    if idle is not None:
        idle()
        db.expire(org)

# ---------------------------------------------------------------------------------------------
# Who counts as relevant. `titles` go to LinkedIn's current-title filter; `patterns` are the rules
# fallback for deciding which group a returned title belongs to.

GROUPS: dict[str, dict] = {
    "owners": {
        "label": "Owners & decision makers",
        "titles": ["Founder", "Co-Founder", "Owner", "Proprietor", "CEO", "Managing Director", "Director", "Partner",
                   "Managing Partner", "Principal Officer", "President", "Chairman"],
        "patterns": [r"\bfounder\b", r"\bco-?founder\b", r"\bowner\b", r"\bproprietor\b", r"\bceo\b", r"\bchief executive\b",
                     r"\bmanaging director\b", r"\bmd\b", r"\bdirector\b", r"\bpartner\b", r"\bprincipal\b", r"\bpresident\b",
                     r"\bchairman\b", r"\bchairperson\b", r"\bcoo\b", r"\bchief operating\b", r"\bwhole[- ]time director\b"],
    },
    "sales": {
        "label": "Sales & partnership heads",
        "titles": ["Head of Business Development", "Business Development Manager", "Head of Sales", "Sales Head",
                   "Head of Distribution", "Head of Partnerships", "Partnerships Manager", "Alliances Head", "Channel Head",
                   "Chief Business Officer"],
        "patterns": [r"business development", r"\bbd\b", r"\bsales\b", r"\bdistribution\b", r"\bpartnerships?\b", r"\balliances?\b",
                     r"\bchannel\b", r"\bchief business officer\b", r"\bcbo\b", r"\bgrowth\b", r"\bacquisition\b"],
        # A sales title must be a senior one to count here (a "Sales Executive" isn't a decision maker).
        "senior": r"\b(head|chief|vp|vice president|avp|director|manager|lead|gm|general manager|president|officer)\b",
    },
    "investment": {
        "label": "Investment & product heads",
        "titles": ["Chief Investment Officer", "Head of Products", "Product Head", "Head of Research", "Head of Investments",
                   "Fund Manager", "Portfolio Manager"],
        "patterns": [r"\bcio\b", r"\bchief investment\b", r"\bhead of (products?|research|investments?)\b", r"\bproducts? head\b",
                     r"\bresearch head\b", r"\bfund manager\b", r"\bportfolio manager\b", r"\binvestment (head|director|strategist)\b",
                     r"\bproduct (head|manager|lead)\b", r"\bfund selection\b"],
    },
    "wealth": {
        "label": "Wealth & relationship managers",
        "titles": ["Wealth Manager", "Relationship Manager", "Senior Relationship Manager", "Financial Advisor",
                   "Financial Planner", "Investment Advisor", "Private Banker"],
        "patterns": [r"\bwealth\b", r"\brelationship manager\b", r"\b(s?rm)\b", r"\bfinancial (advisor|adviser|planner|consultant)\b",
                     r"\binvestment (advisor|adviser|consultant)\b", r"\bprivate bank(er|ing)\b", r"\bclient (relationship|partner)\b",
                     r"\bmutual fund distributor\b", r"\bmfd\b", r"\bcertified financial planner\b", r"\bcfp\b"],
    },
}
GROUP_ORDER = ["owners", "sales", "investment", "wealth"]
# The order in which a title is tested: specific functions before the generic "Director"/"Partner".
_CLASSIFY_ORDER = ["investment", "sales", "owners", "wealth"]
_COMPILED = {g: [re.compile(p, re.I) for p in GROUPS[g]["patterns"]] for g in GROUPS}
_SALES_SENIOR = re.compile(GROUPS["sales"]["senior"], re.I)


def role_group(title: str | None) -> str | None:
    """Rules fallback: the role group a title belongs to, or None."""
    t = (title or "").strip()
    if not t:
        return None
    for g in _CLASSIFY_ORDER:
        if any(p.search(t) for p in _COMPILED[g]):
            if g == "sales" and not _SALES_SENIOR.search(t):
                continue
            return g
    return None


def search_titles(groups: list[str]) -> list[str]:
    return [t for g in GROUP_ORDER if g in groups for t in GROUPS[g]["titles"]]


def clean_groups(groups: list[str] | None) -> list[str]:
    gs = [g for g in GROUP_ORDER if not groups or g in groups]
    return gs or list(GROUP_ORDER)


# ---------------------------------------------------------------------------------------------
# Claude

NIVESHAAY = ("Niveshaay Investment Advisors is a SEBI-registered investment adviser and research analyst in India. It is "
             "looking for distribution partners (mutual fund distributors, PMS/AIF distributors, wealth managers, IFAs) who "
             "can offer its equity products (PMS, AIF, model portfolios / equity advisory) to affluent and HNI clients.")


class CompanyPick(BaseModel):
    match: int | None = Field(description="Index of the candidate page that is this firm, or null if none clearly is")
    confidence: Literal["high", "medium", "low"]
    reason: str = Field(description="One or two sentences: the evidence for (or against) the match")


class PersonGrade(BaseModel):
    index: int
    group: Literal["owners", "sales", "investment", "wealth", "not_relevant"]
    priority: int = Field(description="Who to approach first at this firm for a partnership: 1 = first. Unique per person.")
    note: str = Field(description="Under 140 characters: why this person matters (or not) for a distribution partnership")


class PeopleGrades(BaseModel):
    people: list[PersonGrade]


def _claude(db: Session) -> anthropic.Anthropic | None:
    s = get_settings()
    if not s.anthropic_api_key:
        return None
    if not shared_budget.is_shared() and not usage.within_budget(db, "anthropic", s.llm_daily_budget_usd):
        return None
    if not shared_budget.claude_allowed():
        return None
    return anthropic.Anthropic(api_key=s.anthropic_api_key)


def _ask(db: Session, system: str, content: str, schema: type[BaseModel], feature: str, idle: Idle = None):
    """One structured Claude call, counted against the (shared) AI budget. None if unavailable or failed."""
    client = _claude(db)
    if client is None:
        return None
    if idle is not None:
        idle()
    s = get_settings()
    try:
        resp = client.messages.parse(model=s.llm_model, max_tokens=16000, system=system,
                                     output_config={"effort": s.linkedin_llm_effort},
                                     messages=[{"role": "user", "content": content}], output_format=schema)
    except Exception as e:  # noqa: BLE001 — any failure here means the title rules decide instead
        log.warning("Claude unavailable for %s: %s", feature, e)
        return None
    shared_budget.report(feature, s.llm_model, resp.usage.input_tokens, resp.usage.output_tokens)
    usage.record(db, "anthropic", 1, (resp.usage.input_tokens * s.llm_input_cost_per_mtok
                                      + resp.usage.output_tokens * s.llm_output_cost_per_mtok) / 1_000_000)
    if resp.stop_reason == "refusal":
        return None
    return resp.parsed_output


COMPANY_SYSTEM = f"""{NIVESHAAY}

You decide which LinkedIn company page, if any, belongs to one Indian financial-distribution firm from
Niveshaay's prospect list. Use only the data given; do not rely on outside knowledge.
- A page is the firm only if it is the same business: the same name once legal suffixes (Pvt Ltd,
  Private Limited, LLP, Ltd) are ignored, or the page's address slug clearly matching the firm's
  website, and nothing contradicts it (an unrelated industry, a different city with no sign of
  presence in the firm's city).
- Similar names of different businesses are very common in India ("Shree Investments",
  "Wealth Partners"). If two pages fit about equally, or the evidence is thin, answer null.
- confidence "high" only when the name (or website slug) matches AND at least one of city or a
  financial industry agrees, with no rival page that fits as well."""

PEOPLE_SYSTEM = f"""{NIVESHAAY}

You grade the people currently working at one of Niveshaay's prospective distribution partners, to
decide whom Niveshaay's partnerships team should approach. You see only each person's current job
title at the firm, years there, and city (no names). Groups:
- owners: owners and decision makers (founder, owner, CEO, MD, director, partner, principal officer)
- sales: senior sales / business development / distribution / partnership / alliance heads
- investment: investment and product heads (CIO, head of products, research, fund selection)
- wealth: wealth managers, relationship managers, financial advisors and planners serving clients
- not_relevant: anyone who would not decide on or champion adding a new product partner (support,
  operations, HR, IT, accounts, interns, junior sales executives, unrelated roles)
priority: rank everyone (not_relevant last) by who to approach first for a distribution
partnership: decision makers who can sign a partnership first, then the heads who would champion it,
then senior client-facing advisors. Use each priority number once. Keep each note short and specific."""


def ai_pick_company(db: Session, org: Organization, ranked: list[dict], idle: Idle = None) -> CompanyPick | None:
    if not ranked:
        return None
    firm = {"name": org.name, "city": org.city_name, "state": org.state, "website": org.website,
            "category": org.category, "products": [p.product for p in org.products]}
    cands = [{"index": i, "name": c["name"], "linkedin_page": c["url"], "location": c.get("location"),
              "industry": c.get("industry"), "followers": c.get("followers"), "signals_found": c.get("signals")}
             for i, c in enumerate(ranked)]
    out = _ask(db, COMPANY_SYSTEM, f"<firm>\n{json.dumps(firm, ensure_ascii=False)}\n</firm>\n<candidate_pages>\n"
                                   f"{json.dumps(cands, ensure_ascii=False, indent=1)}\n</candidate_pages>",
               CompanyPick, "distributor-linkedin-company", idle)
    if out is not None and out.match is not None and not (0 <= out.match < len(ranked)):
        out.match = None
    return out


def ai_grade_people(db: Session, org: Organization, rows: list[dict], idle: Idle = None) -> dict[int, PersonGrade] | None:
    if not rows:
        return None
    firm = {"name": org.name, "city": org.city_name, "category": org.category}
    people = [{"index": i, "title": r["title"], "years_at_firm": r.get("years"), "city": r.get("city")} for i, r in enumerate(rows)]
    out = _ask(db, PEOPLE_SYSTEM, f"<firm>\n{json.dumps(firm, ensure_ascii=False)}\n</firm>\n<people>\n"
                                  f"{json.dumps(people, ensure_ascii=False, indent=1)}\n</people>",
               PeopleGrades, "distributor-linkedin-people", idle)
    if out is None:
        return None
    return {g.index: g for g in out.people if 0 <= g.index < len(rows)}


# ---------------------------------------------------------------------------------------------
# The firm's LinkedIn page

_COMPANY_URL = re.compile(r"^(?:https?://)?(?:[a-z]{2,3}\.)?linkedin\.com/company/([^/?#\s]+)", re.I)
_FIN_INDUSTRIES = ("financial services", "investment management", "capital markets", "banking", "investment banking",
                   "insurance", "venture capital", "wealth")


def company_url(raw: str | None) -> str | None:
    """A LinkedIn company page address in one canonical form, or None if it isn't one."""
    m = _COMPANY_URL.match((raw or "").strip())
    return f"https://www.linkedin.com/company/{m.group(1).strip('/').lower()}" if m else None


def _slug(url: str | None) -> str | None:
    m = _COMPANY_URL.match(url or "")
    return m.group(1).strip("/").lower() if m else None


def _metro_words(org: Organization) -> list[str]:
    city = (org.city_name or "").split(" and ")[0].strip().lower()
    return [w for w in re.split(r"[\s/,]+", city) if len(w) > 2]


def rank_candidates(org: Organization, companies: list[dict]) -> list[dict]:
    org_norm = normalize_name(org.name)
    domain_label = (org.domain or "").split(".")[0].replace("-", "").lower()
    metro = _metro_words(org)
    out = []
    for c in companies:
        url = company_url(c.get("linkedinUrl") or c.get("url"))
        if not url:
            continue
        name = c.get("name") or ""
        norm = normalize_name(name)
        location = ((c.get("location") or {}).get("linkedinText") if isinstance(c.get("location"), dict) else c.get("location")) or ""
        industry = c.get("industry") or ""
        slug = (c.get("universalName") or _slug(url) or "").replace("-", "").lower()
        signals = {
            "same_name": bool(norm) and norm == org_norm,
            "similar_name": SequenceMatcher(None, norm, org_norm).ratio() >= 0.9,
            "website_matches_page": bool(domain_label) and bool(slug) and (slug == domain_label or slug.startswith(domain_label)
                                                                           or domain_label.startswith(slug)),
            "same_city": bool(metro) and any(w in location.lower() for w in metro),
            "financial_industry": any(k in industry.lower() for k in _FIN_INDUSTRIES),
        }
        score = (4 * signals["website_matches_page"] + 3 * signals["same_name"] + 1 * signals["similar_name"]
                 + 1 * signals["same_city"] + 1 * signals["financial_industry"])
        out.append({"name": name, "url": url, "company_id": str(c.get("id") or "") or None, "location": location or None,
                    "industry": industry or None, "followers": c.get("followers"), "score": score,
                    "signals": [k for k, v in signals.items() if v]})
    return sorted(out, key=lambda x: -x["score"])


def decide(ranked: list[dict]) -> tuple[dict | None, str]:
    """Rules: (chosen page, status). Automatic only on strong evidence; otherwise a person chooses."""
    if not ranked:
        return None, "not_found"
    top = ranked[0]
    sig = set(top["signals"])
    rivals = [c for c in ranked[1:] if c["score"] >= top["score"]]
    if "website_matches_page" in sig and ("same_name" in sig or "similar_name" in sig or "financial_industry" in sig) and not rivals:
        return top, "found"
    if "same_name" in sig and ({"same_city", "financial_industry"} & sig) and not rivals:
        return top, "found"
    return None, "ambiguous"


def combine(ranked: list[dict], rules: tuple[dict | None, str], ai: CompanyPick | None) -> tuple[dict | None, str, str]:
    """Rules and Claude together: (chosen, status, how it was decided)."""
    chosen, status = rules
    if not ranked:
        return None, "not_found", "no pages found"
    if ai is None:
        return chosen, status, "title/name rules (Claude not used)"
    pick = ranked[ai.match] if ai.match is not None else None
    if ai.confidence == "high":
        if pick is not None and (chosen is None or chosen["url"] == pick["url"]):
            return pick, "found", f"Claude: {ai.reason}"
        if pick is None:
            return None, "ambiguous", f"Claude found no clear match: {ai.reason}"
        return None, "ambiguous", f"Claude and the rules disagree: {ai.reason}"  # chose different pages
    if chosen is not None and pick is not None and pick["url"] == chosen["url"]:
        return chosen, "found", f"rules, and Claude agrees ({ai.confidence}): {ai.reason}"
    return None, "ambiguous", f"Claude ({ai.confidence} confidence): {ai.reason}"


# ---------------------------------------------------------------------------------------------

@dataclass
class PeopleResult:
    status: str  # done | needs_company | not_found | skipped
    message: str
    cost_usd: float = 0.0
    runs: int = 0  # paid Apify runs made
    returned: int = 0
    added: int = 0
    updated: int = 0
    not_relevant: int = 0
    other_company: int = 0
    graded_by: str | None = None
    candidates: dict | None = None


def looks_individual(org: Organization) -> bool:
    if any(r.holder_type == "individual" for r in org.registrations):
        return True
    if any(r.holder_type == "non_individual" for r in org.registrations):
        return False
    return guess_holder_type(org.name) == "individual"


def find_company(db: Session, org: Organization, client: ApifyLinkedIn, job_id: int | None = None,
                 idle: Idle = None) -> tuple[str, float]:
    """Search LinkedIn for the firm's page and record the outcome on the firm (its page: the one found, or none).
    Returns (status, Apify cost). Nothing on the firm changes if the search fails."""
    query = normalize_name(org.name) or org.name
    _pause(db, org, idle)
    try:
        res = client.search_companies(query, max_items=5)
    except ApifyError as e:
        _spent(db, e.cost_usd)
        raise
    _spent(db, res.cost_usd)
    ranked = rank_candidates(org, res.items)
    ai = ai_pick_company(db, org, ranked, idle)
    chosen, status, how = combine(ranked, decide(ranked), ai)
    org.linkedin_checked_at = datetime.now(timezone.utc)
    org.linkedin_candidates = {"items": ranked[:5], "decided_by": how,
                               "claude_pick": (ranked[ai.match]["url"] if ai and ai.match is not None else None)} if ranked else None
    org.linkedin_status = status
    org.linkedin_url, org.linkedin_company_id = (chosen["url"], chosen["company_id"]) if chosen else (None, None)
    if chosen:
        add_evidence(db, org.id, SourceKey.LINKEDIN_APIFY, "linkedin_company", chosen["url"], chosen["url"],
                     excerpt=f"{chosen['name']} · {chosen.get('location') or ''} · {chosen.get('industry') or ''} · {how}"[:2000],
                     job_id=job_id)
    db.flush()
    return status, res.cost_usd


def _candidate_items(org: Organization) -> list[dict]:
    c = org.linkedin_candidates
    return (c.get("items") if isinstance(c, dict) else c) or []


def set_company(db: Session, org: Organization, url: str | None) -> None:
    """A person sets (or clears) the firm's LinkedIn page."""
    if url is None:
        org.linkedin_url = org.linkedin_company_id = None
        org.linkedin_status = None
        return
    canon = company_url(url)
    if not canon:
        raise ValueError("Not a LinkedIn company page address (it should look like https://www.linkedin.com/company/…)")
    known = next((c for c in _candidate_items(org) if c.get("url") == canon), None)
    org.linkedin_url = canon
    org.linkedin_company_id = (known or {}).get("company_id")
    org.linkedin_status = "manual"
    add_evidence(db, org.id, SourceKey.LINKEDIN_APIFY, "linkedin_company", canon, canon, excerpt="Set by a team member")


def _current_position(person: dict, org: Organization) -> dict | None:
    positions = [p for p in (person.get("currentPositions") or []) if p.get("current", True)]
    if org.linkedin_company_id:
        return next((p for p in positions if str(p.get("companyId") or "") == org.linkedin_company_id), None)
    slug = _slug(org.linkedin_url)
    hit = next((p for p in positions if slug and _slug(p.get("companyLinkedinUrl")) == slug), None)
    # A page set by hand has no id yet; the search itself was limited to that company.
    return hit or (positions[0] if positions else None)


def _profile_url(person: dict) -> str | None:
    u = (person.get("linkedinUrl") or "").split("?")[0].rstrip("/")
    return u if re.match(r"^https://(www\.)?linkedin\.com/in/[^/]+$", u) else None


def _years(pos: dict) -> float | None:
    t = pos.get("tenureAtCompany") or pos.get("tenureAtPosition") or {}
    if not isinstance(t, dict) or not (t.get("numYears") or t.get("numMonths")):
        return None
    return round((t.get("numYears") or 0) + (t.get("numMonths") or 0) / 12, 1)


def fetch_people(db: Session, org: Organization, client: ApifyLinkedIn, groups: list[str] | None = None,
                 max_people: int | None = None, job_id: int | None = None, idle: Idle = None) -> PeopleResult:
    groups = clean_groups(groups)
    max_people = max(1, min(int(max_people or get_settings().apify_people_per_firm), 25))
    cost, runs = 0.0, 0

    if not org.linkedin_url:
        if org.linkedin_status in ("ambiguous", "not_found"):
            return PeopleResult("needs_company", _needs_company_msg(org), candidates=org.linkedin_candidates)
        if looks_individual(org):
            return PeopleResult("skipped", "This looks like an individual ARN holder, not a firm, so it has no LinkedIn company "
                                           "page to search. If it does have one, paste its address.")
        status, cost = find_company(db, org, client, job_id, idle)
        runs = 1
        if status != "found":
            return PeopleResult("needs_company" if status == "ambiguous" else "not_found", _needs_company_msg(org),
                                cost_usd=cost, runs=1, candidates=org.linkedin_candidates)

    url = org.linkedin_url
    _pause(db, org, idle)
    try:
        res = client.company_employees(url, search_titles(groups), max_people)
    except ApifyError as e:
        _spent(db, e.cost_usd)
        raise
    _spent(db, res.cost_usd)
    cost += res.cost_usd
    out = PeopleResult("done", "", cost_usd=cost, runs=runs + 1, returned=len(res.items))
    if org.merged_into_id or org.linkedin_url != url:  # merged, or its page changed, while the search ran
        out.status, out.message = "skipped", ("The firm was merged into another prospect while the search ran; nothing "
                                              "was saved." if org.merged_into_id else
                                              "The firm's LinkedIn page was changed while the search ran; nothing was saved.")
        return out

    # Learn the company's id from the people found, if its page was set by hand.
    if not org.linkedin_company_id:
        ids = [str(p.get("companyId")) for x in res.items for p in (x.get("currentPositions") or [])[:1] if p.get("companyId")]
        if ids:
            org.linkedin_company_id = max(set(ids), key=ids.count)

    rows: list[dict] = []
    for person in res.items:
        name = " ".join(x for x in (person.get("firstName"), person.get("lastName")) if x).strip()
        profile = _profile_url(person)
        if not name or name.lower() == "linkedin member" or not profile:
            out.not_relevant += 1
            continue
        pos = _current_position(person, org)
        if not pos:
            out.other_company += 1
            continue
        loc = person.get("location")
        city = (loc.get("linkedinText") if isinstance(loc, dict) else loc) or None
        rows.append({"name": name, "profile": profile, "title": (pos.get("title") or "").strip()[:200] or None,
                     "company": pos.get("companyName"), "city": city, "years": _years(pos)})

    grades = ai_grade_people(db, org, rows, idle)
    out.graded_by = "claude" if grades is not None else "rules"
    for i, r in enumerate(rows):
        g = (grades or {}).get(i)
        group = g.group if g else role_group(r["title"])
        if group not in groups:
            out.not_relevant += 1
            continue
        norm = normalize_name(r["name"])
        existing = next((c for c in org.contacts if c.contact_type == "person" and c.normalized_value == norm), None)
        contact, created = upsert_contact(db, org, "person", r["name"], norm, SourceKey.LINKEDIN_APIFY, r["profile"], True, job_id,
                                          person_name=r["name"], designation=r["title"])
        if existing is not None and existing.source_key == SourceKey.LINKEDIN_APIFY:
            contact.designation = r["title"] or contact.designation  # their current title on LinkedIn
        contact.profile_url = r["profile"]
        contact.role_group = group
        contact.role_priority = g.priority if g else GROUP_ORDER.index(group) + 1
        contact.role_note = (g.note[:300] if g else None)
        add_evidence(db, org.id, SourceKey.LINKEDIN_APIFY, "linkedin_person", f"{r['name']} — {r['title'] or 'no title'}", r["profile"],
                     excerpt=" · ".join(x for x in (GROUPS[group]["label"], r["company"], r["city"],
                                                    f"{r['years']} yrs at firm" if r["years"] else None) if x), job_id=job_id)
        if created:
            out.added += 1
        else:
            out.updated += 1

    org.linkedin_people_at = datetime.now(timezone.utc)
    contact_verification.refresh_org_contact_status(org)
    arn_verification.sync_org_status(db, org)
    scoring.compute(db, org)
    review.refresh_review_reasons(db, org)
    db.flush()
    parts = [f"{out.added} new", f"{out.updated} already known"]
    if out.not_relevant:
        parts.append(f"{out.not_relevant} not in the chosen roles")
    if out.other_company:
        parts.append(f"{out.other_company} not currently at this firm")
    out.message = (f"{out.returned} found on LinkedIn: " + ", ".join(parts)
                   + (" · graded by Claude" if out.graded_by == "claude" else " · graded by title rules (Claude not used)"))
    return out


def _needs_company_msg(org: Organization) -> str:
    if org.linkedin_status == "not_found":
        return "No LinkedIn company page was found for this firm. If it has one, paste its address."
    return "Several LinkedIn pages could be this firm. Choose the right one (or paste its address), then search again."


def _spent(db: Session, cost: float) -> None:
    if cost:
        usage.record(db, "apify", 1, cost)


def people_of(org: Organization) -> list[dict]:
    """The firm's people found on LinkedIn (or matched to someone found there), who to approach first first."""
    rows = []
    for c in org.contacts:
        if c.contact_type != "person" or not (c.profile_url or c.source_key == SourceKey.LINKEDIN_APIFY):
            continue
        g = c.role_group or role_group(c.designation)
        rows.append({"id": c.id, "name": c.person_name or c.value, "title": c.designation, "group": g,
                     "group_label": GROUPS[g]["label"] if g in GROUPS else "Other", "priority": c.role_priority,
                     "note": c.role_note, "profile_url": c.profile_url or c.source_url, "source": c.source_key,
                     "added_at": c.created_at, "status": c.verification_status})
    order = {g: i for i, g in enumerate(GROUP_ORDER)}
    return sorted(rows, key=lambda r: (r["priority"] if r["priority"] is not None else 99, order.get(r["group"], 9),
                                       (r["name"] or "").lower()))


def linkedin_block(org: Organization) -> dict:
    c = org.linkedin_candidates if isinstance(org.linkedin_candidates, dict) else {"items": org.linkedin_candidates or []}
    return {"url": org.linkedin_url, "status": org.linkedin_status, "company_id": org.linkedin_company_id,
            "candidates": c.get("items") or [], "decided_by": c.get("decided_by"), "claude_pick": c.get("claude_pick"),
            "checked_at": org.linkedin_checked_at, "people_at": org.linkedin_people_at, "people": people_of(org),
            "looks_individual": looks_individual(org)}


def groups_meta() -> list[dict]:
    return [{"key": g, "label": GROUPS[g]["label"], "titles": GROUPS[g]["titles"]} for g in GROUP_ORDER]
