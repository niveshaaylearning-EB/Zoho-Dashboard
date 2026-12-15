"""Job handlers. Each handler is resumable: it reads its checkpoint, works in units, and calls
ctx.checkpoint_and_check() after every unit so pause/stop take effect promptly."""

import time

from sqlalchemy import event, func, or_, select
from sqlalchemy.orm import selectinload

from ..config import get_settings
from ..connectors.google_places import DEFAULT_KEYWORDS, GooglePlacesConnector, PlacesError
from ..connectors.search_api import DEFAULT_QUERY_TEMPLATES, SearchError, get_provider
from ..connectors.website import PoliteFetcher, enrich_website
from ..enums import JobType, SourceKey
from ..models import City, Organization, SourceEvidence
from ..services import arn_verification, classifier, contact_verification, dedup, governance, review, scoring, usage
from ..services import direct_email, website_finder
from ..services.enrichment import apply_website_result, has_distributor_signal
from ..services.ingest import RawProspect, add_evidence, ingest_prospect
from ..services.org_batch import BATCH_SIZE, ORG_LOADS, OrgBatch, batches, load_orgs
from .runner import JobContext


def _cities(ctx: JobContext) -> list[City]:
    ids = ctx.params.get("city_ids") or []
    q = select(City).where(City.is_active.is_(True)).order_by(City.sort_order)
    if ids:
        q = q.where(City.id.in_(ids))
    return list(ctx.db.scalars(q))


def _post_process(ctx: JobContext, org: Organization, batch: OrgBatch) -> None:
    arn_verification.sync_org_status(ctx.db, org, batch=batch)
    scoring.compute(ctx.db, org, batch)
    review.refresh_review_reasons(ctx.db, org, batch)


def _post_process_all(ctx: JobContext, orgs: list[Organization]) -> None:
    """Post-process the firms a results page created or matched, together (each once, in batches)."""
    ctx.db.flush()
    for batch_orgs, batch in batches(ctx.db, list(dict.fromkeys(o.id for o in orgs))):
        for org in batch_orgs:
            _post_process(ctx, org, batch)


# ---------------------------------------------------------------- discovery

def discovery(ctx: JobContext) -> str:
    """Units = (source, city, keyword). Places pages and search offsets are checkpointed within a unit."""
    s = get_settings()
    requested = ctx.params.get("sources") or ["google_places"]
    sources = [src for src in requested if governance.source_enabled(ctx.db, src)]
    for src in set(requested) - set(sources):
        ctx.event(f"Source '{src}' is disabled in Settings — skipped", "warning", src)
    keywords = ctx.params.get("keywords") or DEFAULT_KEYWORDS
    templates = ctx.params.get("query_templates") or DEFAULT_QUERY_TEMPLATES
    target = int(ctx.params.get("target_leads") or 0)
    max_pages = int(ctx.params.get("max_pages_per_query") or 3)
    enrich_inline = bool(ctx.params.get("enrich_inline", False))

    units: list[tuple[str, int, str]] = []
    for city in _cities(ctx):
        if "google_places" in sources:
            units += [("google_places", city.id, f"{kw} in {city.name.replace(' and ', ' / ')}") for kw in keywords]
        if "search_api" in sources:
            units += [("search_api", city.id, t.format(city=city.name.split(" and ")[0])) for t in templates]
    ctx.set_total(len(units))

    places = search = fetcher = None
    if "google_places" in sources:
        try:
            places = GooglePlacesConnector()
        except PlacesError as e:
            ctx.event(f"Google Places unavailable: {e}", "error", "google_places")
    if "search_api" in sources:
        try:
            search = get_provider()
        except SearchError as e:
            ctx.event(f"Search API unavailable: {e}", "error", "search_api")
    if "search_api" in sources or (enrich_inline and governance.source_enabled(ctx.db, SourceKey.WEBSITE)):
        fetcher = PoliteFetcher()

    cp = ctx.checkpoint
    start = int(cp.get("unit_index", 0))
    seen_domains: set[str] = set(cp.get("seen_domains", []))
    for i in range(start, len(units)):
        source, city_id, query = units[i]
        if target and ctx.job.records_created >= target:
            ctx.event(f"Target of {target} new prospects reached")
            break
        if source == "google_places" and places:
            token = cp.get("page_token") if i == start else None
            page_no = int(cp.get("page_no", 0)) if i == start else 0
            while page_no < max_pages:
                if not usage.within_limit(ctx.db, "google_places", s.places_daily_request_limit):
                    ctx.event("Google Places daily request limit reached — pausing", "warning", "google_places")
                    ctx.save_checkpoint(unit_index=i, page_token=token, page_no=page_no)
                    ctx.job.status = "pause_requested"
                    ctx.checkpoint_and_check()
                try:
                    ctx.idle()  # no transaction held open while Places answers
                    page = places.search(query, token)
                except PlacesError as e:
                    ctx.event(f"[{query}] {e}", "error", "google_places")
                    break
                usage.record(ctx.db, "google_places", 1, s.places_cost_per_request_usd)
                ctx.incr(api_calls=1, estimated_cost_usd=s.places_cost_per_request_usd, records_found=page.raw_count)
                page_orgs = []
                for rp in page.prospects:
                    res = ingest_prospect(ctx.db, rp, ctx.job_id)
                    if res.created:
                        ctx.incr(records_created=1)
                    else:
                        ctx.incr(records_updated=1, duplicates_found=1)
                    if enrich_inline and fetcher and res.organization.website:
                        ctx.db.flush()
                        website, org = res.organization.website, res.organization
                        ctx.idle()
                        apply_website_result(ctx.db, org, enrich_website(website, fetcher), ctx.job_id)
                    page_orgs.append(res.organization)
                _post_process_all(ctx, page_orgs)
                page_no += 1
                token = page.next_page_token
                ctx.save_checkpoint(unit_index=i, page_token=token, page_no=page_no)
                ctx.checkpoint_and_check()
                if not token:
                    break
        elif source == "search_api" and search and fetcher:
            if not usage.within_limit(ctx.db, "search_api", s.search_daily_request_limit):
                ctx.event("Search API daily request limit reached — pausing", "warning", "search_api")
                ctx.save_checkpoint(unit_index=i)
                ctx.job.status = "pause_requested"
                ctx.checkpoint_and_check()
            try:
                ctx.idle()
                hits = search.search(query)
            except SearchError as e:
                ctx.event(f"[{query}] {e}", "error", "search_api")
                hits = []
            usage.record(ctx.db, "search_api", 1, search.cost_per_request)
            ctx.incr(api_calls=1, estimated_cost_usd=search.cost_per_request, records_found=len(hits))
            directory_hits = 0
            for hit in hits:
                if hit.is_directory or not hit.domain:
                    directory_hits += 1
                    continue
                if hit.domain in seen_domains:
                    continue
                seen_domains.add(hit.domain)
                ctx.idle()
                result = enrich_website(f"https://{hit.url.split('://', 1)[-1].split('/', 1)[0]}", fetcher)
                if result.blocked_by_robots:
                    ctx.event(f"{hit.domain}: robots.txt disallows crawling — skipped", "info", "company_website")
                    continue
                if not result.reachable or not has_distributor_signal(result):
                    continue
                name = (hit.title.split("|")[0].split(" - ")[0].strip() or hit.domain)[:300]
                city = ctx.db.get(City, city_id)
                rp = RawProspect(name=name, source_key=SourceKey.SEARCH_API, source_url=hit.url, website=result.final_url,
                                 city=city.name if city else None, excerpt=hit.snippet[:500],
                                 claimed_arns=list(result.arns))
                res = ingest_prospect(ctx.db, rp, ctx.job_id)
                ctx.incr(records_created=1) if res.created else ctx.incr(records_updated=1, duplicates_found=1)
                apply_website_result(ctx.db, res.organization, result, ctx.job_id)
                ctx.db.flush()
                _post_process(ctx, res.organization, OrgBatch(ctx.db, [res.organization]))
                ctx.save_checkpoint(seen_domains=sorted(seen_domains))
                ctx.commit()
            if directory_hits:
                ctx.event(f"[{query}] {directory_hits} directory/aggregator results not crawled (terms)", "info", "search_api")
        ctx.incr(completed_units=1)
        ctx.save_checkpoint(unit_index=i + 1, page_token=None, page_no=0, seen_domains=sorted(seen_domains))
        ctx.checkpoint_and_check()
    return f"{ctx.job.records_created} new, {ctx.job.records_updated} matched existing, {ctx.job.api_calls} API calls"


# ---------------------------------------------------------------- per-organization jobs

def _org_query(ctx: JobContext):
    q = select(Organization).where(Organization.merged_into_id.is_(None))
    p = ctx.params
    if p.get("organization_ids"):
        q = q.where(Organization.id.in_(p["organization_ids"]))
    if p.get("city_ids"):
        q = q.where(Organization.city_id.in_(p["city_ids"]))
    if p.get("category"):
        q = q.where(Organization.category == p["category"])
    return q


# How often a running batch re-reads which of its firms were merged meanwhile (one small query), so a firm a
# reviewer merges while a long job runs is skipped instead of written to the hidden tombstone.
MERGE_RECHECK_SECONDS = 10


def _iterate(ctx: JobContext, q, fn, batch_commit: int = 1) -> int:
    """Run fn(org, batch) for every firm the query selects, in id order, from the checkpoint on.

    Firms are loaded BATCH_SIZE at a time with their collections, and the per-firm steps read everything
    else from the batch (services/org_batch.py), so each firm costs a fraction of a round trip to the
    database; the job's commit every `batch_commit` firms writes the changes (pause/stop are honoured there).

    A firm that fails loses only its own work: the rollback also undoes the firms done since the last commit,
    so those are done again, each committed on its own (no per-firm SAVEPOINT, which would cost round trips
    and a flush for every firm when nothing fails). Only database-only work is redone: a firm whose step made
    a network call (it committed first, via ctx.idle) is committed right after it, so nothing is fetched or
    paid for twice."""
    last_id = int(ctx.checkpoint.get("last_org_id", 0))
    total = ctx.db.scalar(select(func.count()).select_from(q.subquery()))
    ctx.set_total(total)
    limit = ctx.params.get("limit")
    n = 0
    commits = [0]

    def counted(_session) -> None:
        commits[0] += 1

    event.listen(ctx.db, "after_commit", counted)
    try:
        while True:
            orgs = list(ctx.db.scalars(q.where(Organization.id > last_id).order_by(Organization.id).limit(BATCH_SIZE).options(*ORG_LOADS)))
            if not orgs:
                break
            batch = OrgBatch(ctx.db, orgs)
            ids = [o.id for o in orgs]
            merged: set[int] = set()
            checked = time.monotonic()
            pending: list[int] = []  # firms done since the last commit: their work is in the open transaction
            seen_commits = commits[0]
            for i, org in enumerate(orgs):
                oid, code = ids[i], org.prospect_code
                if time.monotonic() - checked >= MERGE_RECHECK_SECONDS:
                    merged = set(ctx.db.scalars(select(Organization.id).where(Organization.id.in_(ids[i:]),
                                                                               Organization.merged_into_id.is_not(None))))
                    checked = time.monotonic()
                if commits[0] != seen_commits:
                    pending, seen_commits = [], commits[0]
                if oid in merged:
                    pass  # merged into another firm while the job ran: its work belongs to the kept firm
                else:
                    try:
                        fn(org, batch)
                        if commits[0] != seen_commits:
                            # fn committed before a network call (ctx.idle: a website, Claude, a paid check):
                            # save what the call brought now, so it is never undone and never paid for twice.
                            ctx.db.commit()
                            pending, seen_commits = [], commits[0]
                        else:
                            pending.append(oid)
                    except Exception as e:  # noqa: BLE001 — record and continue with the next record
                        ctx.db.rollback()
                        ctx.event(f"{code or oid}: {type(e).__name__}: {e}", "error")
                        redo = pending if commits[0] == seen_commits else []
                        _redo(ctx, fn, redo)
                        pending, seen_commits = [], commits[0]
                        # The rollback expired everything loaded: reload the rest of this batch.
                        rest = load_orgs(ctx.db, ids[i + 1:])
                        orgs[i + 1:], ids[i + 1:] = rest, [o.id for o in rest]
                        if rest:
                            batch = OrgBatch(ctx.db, rest)
                last_id = oid
                n += 1
                ctx.incr(completed_units=1)
                ctx.save_checkpoint(last_org_id=last_id)
                if n % batch_commit == 0:
                    ctx.checkpoint_and_check()
                if limit and n >= int(limit):
                    ctx.checkpoint_and_check()
                    return n
        ctx.checkpoint_and_check()
        return n
    finally:
        event.remove(ctx.db, "after_commit", counted)


def _redo(ctx: JobContext, fn, ids: list[int]) -> None:
    """Do these firms again after a rollback undid their work, committing each, so a second failure can only
    undo its own firm. Their progress counts went with the rollback too, so they are added back."""
    for oid in ids:
        orgs = load_orgs(ctx.db, [oid])
        try:
            if orgs and not orgs[0].merged_into_id:
                fn(orgs[0], OrgBatch(ctx.db, orgs))
            ctx.incr(completed_units=1)
            ctx.commit()
        except Exception as e:  # noqa: BLE001
            ctx.db.rollback()
            ctx.event(f"{(orgs[0].prospect_code if orgs else None) or oid}: {type(e).__name__}: {e}", "error")
            ctx.incr(completed_units=1)
            ctx.commit()


def enrich_websites(ctx: JobContext) -> str:
    if not governance.source_enabled(ctx.db, SourceKey.WEBSITE):
        ctx.event("Company website enrichment is disabled in Settings", "warning", "company_website")
        return "Skipped: source disabled"
    fetcher = PoliteFetcher()
    q = _org_query(ctx).where(Organization.website.is_not(None))
    if ctx.params.get("only_unenriched", True):
        enriched = select(SourceEvidence.organization_id).where(SourceEvidence.field_name.in_(["website_reachable", "website_unreachable"]))
        q = q.where(Organization.id.not_in(enriched))
    stats = {"emails": 0, "phones": 0, "persons": 0, "arns": 0, "blocked": 0}

    def fn(org: Organization, batch: OrgBatch):
        ctx.idle()  # the crawl takes seconds: no transaction open meanwhile
        result = enrich_website(org.website, fetcher)
        if result.blocked_by_robots:
            stats["blocked"] += 1
            ctx.event(f"{org.prospect_code} {org.domain}: robots.txt disallows crawling", "info", "company_website")
        st = apply_website_result(ctx.db, org, result, ctx.job_id)
        ctx.db.flush()
        batch.reload_evidence(org.id)  # the website just added evidence for this firm
        for k in ("emails", "phones", "persons", "arns"):
            stats[k] += st[k]
        if result.reachable:
            ctx.incr(records_updated=1)
        if ctx.params.get("use_ai", True):
            ctx.idle()  # Claude may take seconds
        classifier.classify(ctx.db, org, use_ai=bool(ctx.params.get("use_ai", True)), batch=batch)
        _post_process(ctx, org, batch)

    n = _iterate(ctx, q, fn)
    return f"{n} websites processed; new emails {stats['emails']}, phones {stats['phones']}, persons {stats['persons']}, ARN claims {stats['arns']}, robots-blocked {stats['blocked']}"


def find_websites(ctx: JobContext) -> str:
    """Firms with no website and no email: guess their web address from the name, accept it only when the
    site proves it is theirs (website_finder), then read its contact pages for emails. Free: no search API,
    no Claude. Each firm is tried once (evidence 'website_search'); individuals are skipped."""
    if not governance.source_enabled(ctx.db, SourceKey.WEBSITE):
        ctx.event("Company website enrichment is disabled in Settings", "warning", "company_website")
        return "Skipped: source disabled"
    from ..services.prospect_query import _has_contact

    tried = select(SourceEvidence.organization_id).where(SourceEvidence.field_name == "website_search")
    pool = (_org_query(ctx).where(Organization.website.is_(None), Organization.do_not_contact.is_(False),
                                  ~_has_contact("email"), Organization.id.not_in(tried)))
    rows = ctx.db.execute(pool.with_only_columns(Organization.id, Organization.name)).all()
    ids = [i for i, name in rows if not direct_email._looks_like_person(name) and not website_finder.HUF.search(name or "")]
    ctx.event(f"{len(ids)} firms to try ({len(rows) - len(ids)} individuals skipped)", "info", "company_website")
    if not ids:
        return "No firms left to try"
    fetcher = PoliteFetcher()
    stats = {"found": 0, "emails": 0, "phones": 0}

    def fn(org: Organization, batch: OrgBatch):
        ctx.idle()  # DNS lookups and fetches take seconds: no transaction open meanwhile
        hit = website_finder.find_website(org.name, [r.arn for r in org.registrations], fetcher)
        if not hit:
            add_evidence(ctx.db, org.id, SourceKey.WEBSITE, "website_search", "not found", None,
                         excerpt="Tried: " + ", ".join(website_finder.candidate_domains(org.name)), job_id=ctx.job_id)
            return
        url, why, _ = hit
        add_evidence(ctx.db, org.id, SourceKey.WEBSITE, "website_search", "found", url, excerpt=f"Address guessed from the name; {why}",
                     job_id=ctx.job_id)
        result = enrich_website(url, fetcher)  # now the contact pages too
        st = apply_website_result(ctx.db, org, result, ctx.job_id)
        ctx.db.flush()
        batch.reload_evidence(org.id)
        stats["found"] += 1
        stats["emails"] += st["emails"]
        stats["phones"] += st["phones"]
        ctx.incr(records_updated=1)
        ctx.event(f"{org.prospect_code} {org.name}: {url} ({why}); {st['emails']} email(s)", "info", "company_website")
        classifier.classify(ctx.db, org, use_ai=False, batch=batch)
        _post_process(ctx, org, batch)

    n = _iterate(ctx, select(Organization).where(Organization.id.in_(ids)), fn)
    return f"{n} firms tried; websites found {stats['found']}; new emails {stats['emails']}, phones {stats['phones']}"


def verify_arn(ctx: JobContext) -> str:
    expired = arn_verification.recheck_expiry(ctx.db)
    ctx.commit()
    statuses: dict[str, int] = {}

    def fn(org: Organization, batch: OrgBatch):
        st = arn_verification.verify_org(ctx.db, org, batch)
        statuses[st] = statuses.get(st, 0) + 1
        scoring.compute(ctx.db, org, batch)
        review.refresh_review_reasons(ctx.db, org, batch)

    n = _iterate(ctx, _org_query(ctx), fn, batch_commit=25)
    return f"{n} prospects checked; {expired} registrations newly expired; " + ", ".join(f"{k}: {v}" for k, v in sorted(statuses.items()))


def verify_contacts(ctx: JobContext) -> str:
    use_deliv = bool(ctx.params.get("check_deliverability", False))
    counts: dict[str, int] = {}

    def fn(org: Organization, batch: OrgBatch):
        if use_deliv:
            ctx.idle()  # the deliverability service is called per contact
        for c in org.contacts:
            st = contact_verification.verify_contact(ctx.db, c, use_deliverability=use_deliv)
            counts[st] = counts.get(st, 0) + 1
        contact_verification.refresh_org_contact_status(org)
        scoring.compute(ctx.db, org, batch)
        review.refresh_review_reasons(ctx.db, org, batch)

    n = _iterate(ctx, _org_query(ctx), fn, batch_commit=10)
    return f"{n} prospects; contact statuses: " + ", ".join(f"{k}: {v}" for k, v in sorted(counts.items()))


def classify(ctx: JobContext) -> str:
    methods = {"ai": 0, "rules": 0}

    def fn(org: Organization, batch: OrgBatch):
        if ctx.params.get("use_ai", True):
            ctx.idle()  # Claude may take seconds
        methods[classifier.classify(ctx.db, org, use_ai=bool(ctx.params.get("use_ai", True)), batch=batch)] += 1
        scoring.compute(ctx.db, org, batch)
        review.refresh_review_reasons(ctx.db, org, batch)

    n = _iterate(ctx, _org_query(ctx), fn, batch_commit=5)
    return f"{n} classified (Claude: {methods['ai']}, rules: {methods['rules']})"


def score(ctx: JobContext) -> str:
    def fn(org: Organization, batch: OrgBatch):
        scoring.compute(ctx.db, org, batch)
        review.refresh_review_reasons(ctx.db, org, batch)

    n = _iterate(ctx, _org_query(ctx), fn, batch_commit=50)
    return f"{n} prospects scored"


def detect_duplicates(ctx: JobContext) -> str:
    city_ids = ctx.params.get("city_ids") or [None]
    ctx.set_total(len(city_ids))
    created = 0
    for cid in city_ids:
        created += dedup.detect_duplicates(ctx.db, cid)
        ctx.incr(completed_units=1)
        ctx.checkpoint_and_check()
    ctx.incr(duplicates_found=created)
    ids = list(ctx.db.scalars(select(Organization.id).where(Organization.merged_into_id.is_(None)).order_by(Organization.id)))
    for orgs, batch in batches(ctx.db, ids, loads=(selectinload(Organization.contacts),)):
        for org in orgs:
            review.refresh_review_reasons(ctx.db, org, batch)
    ctx.commit()
    return f"{created} new duplicate candidates for review"


def purge_expired_places(ctx: JobContext) -> str:
    ctx.set_total(1)
    stats = governance.purge_expired_places_content(ctx.db)
    ctx.incr(completed_units=1)
    ctx.commit()
    return ", ".join(f"{k}: {v}" for k, v in stats.items())


def retention(ctx: JobContext) -> str:
    ctx.set_total(1)
    stats = governance.apply_retention(ctx.db)
    ctx.incr(completed_units=1)
    ctx.commit()
    return ", ".join(f"{k}: {v}" for k, v in stats.items())


def linkedin_people(ctx: JobContext) -> str:
    """Relevant people on LinkedIn for the top firms, within a spend limit set for this batch.

    Firms in the chosen priorities (best score first), skipping individuals and firms whose LinkedIn
    page couldn't be matched with confidence (those wait for a person to choose). Before each firm the
    most it could cost is checked against what's left of the batch limit, so the limit is never passed;
    the connector separately holds the monthly Apify budget."""
    from ..connectors import apify_linkedin
    from ..connectors.apify_linkedin import ApifyError, BudgetExceeded, company_search_max_cost, employees_max_cost
    from ..services import linkedin_people as lp

    if not governance.source_enabled(ctx.db, SourceKey.LINKEDIN_APIFY):
        ctx.event("LinkedIn via Apify is switched off in Settings", "warning", "linkedin_apify")
        return "Skipped: source disabled"
    if not apify_linkedin.configured():
        ctx.event("APIFY_API_TOKEN is not set", "error", "linkedin_apify")
        return "Skipped: Apify not configured"
    s = get_settings()
    p = ctx.params
    budget = min(max(float(p.get("budget_usd") or 1.0), 0.05), 50.0)
    per_firm = min(max(int(p.get("max_people_per_firm") or s.apify_people_per_firm), 1), 25)
    max_firms = min(max(int(p.get("max_firms") or 20), 1), 500)
    groups = lp.clean_groups(p.get("groups"))
    priorities = p.get("priorities") or ["High Priority", "Medium Priority"]

    ids = ctx.checkpoint.get("ids")
    if ids is None:  # first start: fix the list of firms, so a resume carries on with the same ones
        q = (_org_query(ctx).where(Organization.lead_priority.in_(priorities))
             .where(or_(Organization.linkedin_status.is_(None), Organization.linkedin_status.in_(["found", "manual"]))))
        if p.get("only_without_people", True):
            q = q.where(Organization.linkedin_people_at.is_(None))
        q = q.order_by(func.coalesce(Organization.lead_score, -1).desc(), Organization.id)
        ids = []
        for org in ctx.db.scalars(q):
            if org.linkedin_url or not lp.looks_individual(org):
                ids.append(org.id)
                if len(ids) >= max_firms:
                    break
        ctx.save_checkpoint(ids=ids, pos=0)
        ctx.event(f"{len(ids)} firms to search (limit ${budget:.2f}, up to {per_firm} people each)", "info", "linkedin_apify")
        ctx.checkpoint_and_check()
    ctx.set_total(len(ids))
    client = apify_linkedin.get_client()
    stats = {"done": 0, "needs_company": 0, "not_found": 0, "skipped": 0, "added": 0}
    stop_reason = None

    for i in range(int(ctx.checkpoint.get("pos", 0)), len(ids)):
        org = ctx.db.get(Organization, ids[i])
        if org is None or org.merged_into_id:
            ctx.incr(completed_units=1)
            ctx.save_checkpoint(pos=i + 1)
            continue
        worst = employees_max_cost(per_firm) + (0 if org.linkedin_url else company_search_max_cost(5))
        spent = float(ctx.job.estimated_cost_usd or 0)
        if spent + worst > budget:
            stop_reason = f"Batch limit reached: ${spent:.3f} spent of ${budget:.2f}; the next firm could cost up to ${worst:.3f}."
            break
        try:
            # Apify runs and Claude calls take seconds to minutes: the job commits before each (ctx.idle).
            res = lp.fetch_people(ctx.db, org, client, groups, per_firm, ctx.job_id, idle=ctx.idle)
        except BudgetExceeded as e:
            stop_reason = str(e)
            break
        except ApifyError as e:
            ctx.incr(api_calls=1, estimated_cost_usd=e.cost_usd)
            ctx.event(f"{org.prospect_code} {org.name}: {e}", "error", "linkedin_apify")
        except Exception as e:  # noqa: BLE001 — record and carry on with the next firm
            ctx.db.rollback()
            ctx.event(f"{org.prospect_code}: {type(e).__name__}: {e}", "error", "linkedin_apify")
        else:
            stats[res.status] = stats.get(res.status, 0) + 1
            stats["added"] += res.added
            ctx.incr(api_calls=res.runs, estimated_cost_usd=res.cost_usd, records_found=res.returned,
                     records_created=res.added, records_updated=res.updated)
            ctx.event(f"{org.prospect_code} {org.name}: {res.message} (${res.cost_usd:.3f})", "info", "linkedin_apify")
        ctx.incr(completed_units=1)
        ctx.save_checkpoint(pos=i + 1)
        ctx.checkpoint_and_check()

    if stop_reason:
        ctx.event(stop_reason, "warning", "linkedin_apify")
    ctx.checkpoint_and_check()
    return (f"{stats['done']} firms searched, {stats['added']} new people; {stats['needs_company']} need their LinkedIn page chosen, "
            f"{stats['not_found']} with no page found; ${float(ctx.job.estimated_cost_usd or 0):.3f} spent"
            + (f". Stopped early: {stop_reason}" if stop_reason else ""))


HANDLERS = {
    JobType.LINKEDIN_PEOPLE: linkedin_people,
    JobType.DISCOVERY: discovery,
    JobType.ENRICH_WEBSITES: enrich_websites,
    JobType.FIND_WEBSITES: find_websites,
    JobType.VERIFY_ARN: verify_arn,
    JobType.VERIFY_CONTACTS: verify_contacts,
    JobType.CLASSIFY: classify,
    JobType.SCORE: score,
    JobType.DETECT_DUPLICATES: detect_duplicates,
    JobType.PURGE_EXPIRED_PLACES: purge_expired_places,
    JobType.RETENTION: retention,
}
