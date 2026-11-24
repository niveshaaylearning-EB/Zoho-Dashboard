"""Job handlers. Each handler is resumable: it reads its checkpoint, works in units, and calls
ctx.checkpoint_and_check() after every unit so pause/stop take effect promptly."""

from sqlalchemy import func, select

from ..config import get_settings
from ..connectors.google_places import DEFAULT_KEYWORDS, GooglePlacesConnector, PlacesError
from ..connectors.search_api import DEFAULT_QUERY_TEMPLATES, SearchError, get_provider
from ..connectors.website import PoliteFetcher, enrich_website
from ..enums import JobType, SourceKey
from ..models import City, Organization, SourceEvidence
from ..services import arn_verification, classifier, contact_verification, dedup, governance, review, scoring, usage
from ..services.enrichment import apply_website_result, has_distributor_signal
from ..services.ingest import RawProspect, ingest_prospect
from .runner import JobContext


def _cities(ctx: JobContext) -> list[City]:
    ids = ctx.params.get("city_ids") or []
    q = select(City).where(City.is_active.is_(True)).order_by(City.sort_order)
    if ids:
        q = q.where(City.id.in_(ids))
    return list(ctx.db.scalars(q))


def _post_process(ctx: JobContext, org: Organization) -> None:
    arn_verification.sync_org_status(ctx.db, org)
    scoring.compute(ctx.db, org)
    review.refresh_review_reasons(ctx.db, org)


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
                    page = places.search(query, token)
                except PlacesError as e:
                    ctx.event(f"[{query}] {e}", "error", "google_places")
                    break
                usage.record(ctx.db, "google_places", 1, s.places_cost_per_request_usd)
                ctx.incr(api_calls=1, estimated_cost_usd=s.places_cost_per_request_usd, records_found=page.raw_count)
                for rp in page.prospects:
                    res = ingest_prospect(ctx.db, rp, ctx.job_id)
                    if res.created:
                        ctx.incr(records_created=1)
                    else:
                        ctx.incr(records_updated=1, duplicates_found=1)
                    if enrich_inline and fetcher and res.organization.website:
                        apply_website_result(ctx.db, res.organization, enrich_website(res.organization.website, fetcher), ctx.job_id)
                    _post_process(ctx, res.organization)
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
                _post_process(ctx, res.organization)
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


def _iterate(ctx: JobContext, q, fn, batch_commit: int = 1) -> int:
    last_id = int(ctx.checkpoint.get("last_org_id", 0))
    total = ctx.db.scalar(select(func.count()).select_from(q.subquery()))
    ctx.set_total(total)
    limit = ctx.params.get("limit")
    n = 0
    while True:
        ids = ctx.db.scalars(q.with_only_columns(Organization.id).where(Organization.id > last_id).order_by(Organization.id).limit(200)).all()
        if not ids:
            break
        for oid in ids:
            org = ctx.db.get(Organization, oid)
            try:
                fn(org)
            except Exception as e:  # noqa: BLE001 — record and continue with the next record
                ctx.db.rollback()
                ctx.event(f"{org.prospect_code if org else oid}: {type(e).__name__}: {e}", "error")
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

    def fn(org: Organization):
        result = enrich_website(org.website, fetcher)
        if result.blocked_by_robots:
            stats["blocked"] += 1
            ctx.event(f"{org.prospect_code} {org.domain}: robots.txt disallows crawling", "info", "company_website")
        st = apply_website_result(ctx.db, org, result, ctx.job_id)
        for k in ("emails", "phones", "persons", "arns"):
            stats[k] += st[k]
        if result.reachable:
            ctx.incr(records_updated=1)
        classifier.classify(ctx.db, org, use_ai=bool(ctx.params.get("use_ai", True)))
        _post_process(ctx, org)

    n = _iterate(ctx, q, fn)
    return f"{n} websites processed; new emails {stats['emails']}, phones {stats['phones']}, persons {stats['persons']}, ARN claims {stats['arns']}, robots-blocked {stats['blocked']}"


def verify_arn(ctx: JobContext) -> str:
    expired = arn_verification.recheck_expiry(ctx.db)
    ctx.commit()
    statuses: dict[str, int] = {}

    def fn(org: Organization):
        st = arn_verification.verify_org(ctx.db, org)
        statuses[st] = statuses.get(st, 0) + 1
        scoring.compute(ctx.db, org)
        review.refresh_review_reasons(ctx.db, org)

    n = _iterate(ctx, _org_query(ctx), fn, batch_commit=25)
    return f"{n} prospects checked; {expired} registrations newly expired; " + ", ".join(f"{k}: {v}" for k, v in sorted(statuses.items()))


def verify_contacts(ctx: JobContext) -> str:
    use_deliv = bool(ctx.params.get("check_deliverability", False))
    counts: dict[str, int] = {}

    def fn(org: Organization):
        for c in org.contacts:
            st = contact_verification.verify_contact(ctx.db, c, use_deliverability=use_deliv)
            counts[st] = counts.get(st, 0) + 1
        contact_verification.refresh_org_contact_status(org)
        scoring.compute(ctx.db, org)
        review.refresh_review_reasons(ctx.db, org)

    n = _iterate(ctx, _org_query(ctx), fn, batch_commit=10)
    return f"{n} prospects; contact statuses: " + ", ".join(f"{k}: {v}" for k, v in sorted(counts.items()))


def classify(ctx: JobContext) -> str:
    methods = {"ai": 0, "rules": 0}

    def fn(org: Organization):
        methods[classifier.classify(ctx.db, org, use_ai=bool(ctx.params.get("use_ai", True)))] += 1
        scoring.compute(ctx.db, org)
        review.refresh_review_reasons(ctx.db, org)

    n = _iterate(ctx, _org_query(ctx), fn, batch_commit=5)
    return f"{n} classified (Claude: {methods['ai']}, rules: {methods['rules']})"


def score(ctx: JobContext) -> str:
    def fn(org: Organization):
        scoring.compute(ctx.db, org)
        review.refresh_review_reasons(ctx.db, org)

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
    for org in ctx.db.scalars(select(Organization).where(Organization.merged_into_id.is_(None))):
        review.refresh_review_reasons(ctx.db, org)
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


HANDLERS = {
    JobType.DISCOVERY: discovery,
    JobType.ENRICH_WEBSITES: enrich_websites,
    JobType.VERIFY_ARN: verify_arn,
    JobType.VERIFY_CONTACTS: verify_contacts,
    JobType.CLASSIFY: classify,
    JobType.SCORE: score,
    JobType.DETECT_DUPLICATES: detect_duplicates,
    JobType.PURGE_EXPIRED_PLACES: purge_expired_places,
    JobType.RETENTION: retention,
}
