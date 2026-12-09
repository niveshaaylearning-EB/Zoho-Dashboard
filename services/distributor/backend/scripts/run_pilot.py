"""Phase 4 pilot: discover up to N genuine prospects across the metros, enrich, verify, dedupe, score,
then write a pilot report with source evidence and a review sheet for manual accuracy checks.

Usage (from backend/):
    .venv/Scripts/python -m scripts.run_pilot --target 100
    .venv/Scripts/python -m scripts.run_pilot --target 100 --skip-discovery   # e.g. after an AMFI assisted import

The script never invents data. If no discovery source is configured and the database is empty it
stops and lists what is missing. Accuracy is not self-graded: the report includes a review sheet a
person fills in by opening each source URL.
"""

import argparse
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import func, select

from app.config import get_settings
from app.connectors.search_api import provider_configured
from app.db import SessionLocal
from app.jobs import runner
from app.main import migrate
from app.models import (
    ApiUsage,
    BusinessContact,
    City,
    DiscoveryJob,
    DuplicateCandidate,
    Organization,
    SourceEvidence,
)
from app.seed import seed
from app.services import exporter

PILOT_KEYWORDS = ["Mutual Fund Distributor", "Wealth Management Services", "PMS Distributor"]


def run(job_type: str, params: dict) -> DiscoveryJob:
    with SessionLocal() as db:
        jid = runner.create_job(db, job_type, {**params, "pilot": True}, user_id=None, start=False).id
    print(f"-> {job_type} job #{jid} {params}", flush=True)
    runner.run_job(jid)
    with SessionLocal() as db:
        job = db.get(DiscoveryJob, jid)
        print(f"  {job.status}: {job.message}", flush=True)
        return job


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", type=int, default=100)
    ap.add_argument("--skip-discovery", action="store_true")
    ap.add_argument("--no-ai", action="store_true")
    ap.add_argument("--out", default=str(Path(__file__).resolve().parents[2] / "docs" / "pilot"))
    args = ap.parse_args()
    s = get_settings()

    migrate()
    with SessionLocal() as db:
        seed(db)
        existing = db.scalar(select(func.count()).select_from(Organization)) or 0
        cities = list(db.scalars(select(City).where(City.is_active.is_(True)).order_by(City.sort_order)))

    sources = [x for x, ok in (("google_places", bool(s.google_places_api_key)), ("search_api", provider_configured())) if ok]
    if not args.skip_discovery and not sources:
        print("No discovery source is configured. Set GOOGLE_PLACES_API_KEY and/or BRAVE_SEARCH_API_KEY "
              "(or GOOGLE_CSE_API_KEY + GOOGLE_CSE_CX), or run an AMFI assisted import and use --skip-discovery.")
        return 2
    if args.skip_discovery and existing == 0:
        print("Database is empty and discovery was skipped — nothing to pilot. Import AMFI data first.")
        return 2

    started = datetime.now(timezone.utc)
    pilot_jobs: list[DiscoveryJob] = []
    if not args.skip_discovery:
        total_target = sum(c.target_leads for c in cities) or 1
        for c in cities:
            per_city = max(3, round(args.target * c.target_leads / total_target))
            pilot_jobs.append(run("discovery", {"city_ids": [c.id], "sources": sources, "keywords": PILOT_KEYWORDS,
                                                "max_pages_per_query": 1, "target_leads": per_city}))

    with SessionLocal() as db:
        ids = list(db.scalars(select(Organization.id).where(Organization.merged_into_id.is_(None),
                                                            Organization.created_at >= started if pilot_jobs else True)
                              .order_by(Organization.id).limit(args.target)))
    scope = {"organization_ids": ids}
    pilot_jobs += [
        run("enrich_websites", {**scope, "use_ai": not args.no_ai}),
        run("verify_arn", scope),
        run("verify_contacts", scope),
        run("classify", {**scope, "use_ai": not args.no_ai}),
        run("detect_duplicates", {}),
        run("score", scope),
    ]
    write_report(ids, pilot_jobs, started, Path(args.out))
    return 0


def write_report(ids: list[int], jobs: list[DiscoveryJob], started: datetime, out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    with SessionLocal() as db:
        orgs = list(db.scalars(select(Organization).where(Organization.id.in_(ids))))
        contacts = list(db.scalars(select(BusinessContact).where(BusinessContact.organization_id.in_(ids))))
        evid = list(db.scalars(select(SourceEvidence).where(SourceEvidence.organization_id.in_(ids), SourceEvidence.field_name == "name")))
        usage_rows = list(db.scalars(select(ApiUsage).where(ApiUsage.day >= started.date())))
        dups = db.scalar(select(func.count()).select_from(DuplicateCandidate).where(DuplicateCandidate.status == "pending")) or 0
        xlsx = exporter.run_export(db, {"export_type": "all", "file_format": "xlsx", "include_suppressed": True}, user_id=None)
        db.commit()

        def table(counter: Counter, head: str) -> str:
            lines = [f"| {head} | Count |", "|---|---:|"] + [f"| {k or '—'} | {v} |" for k, v in counter.most_common()]
            return "\n".join(lines)

        sample = sorted(orgs, key=lambda o: o.id)[:25]
        src_url = {e.organization_id: e.source_url for e in evid}
        md = [
            f"# Pilot report — {datetime.now(timezone.utc):%Y-%m-%d %H:%M} UTC", "",
            f"Prospects in pilot scope: **{len(orgs)}** (target {len(ids)} ids). Every figure below is read from the database.", "",
            "## Jobs", "", "| # | Type | Status | Units | New | Matched | Errors | API calls | Est. cost (USD) |", "|---|---|---|---|---:|---:|---:|---:|---:|",
            *[f"| {j.id} | {j.job_type} | {j.status} | {j.completed_units}/{j.total_units} | {j.records_created} | {j.records_updated} | "
              f"{j.errors_count} | {j.api_calls} | {j.estimated_cost_usd:.2f} |" for j in jobs], "",
            "## API usage and cost since pilot start", "", "| Provider | Requests | Cost (USD) |", "|---|---:|---:|",
            *[f"| {u.provider} | {u.requests} | {u.cost_usd:.2f} |" for u in usage_rows], "",
            "## By metro", "", table(Counter(o.city_name for o in orgs), "Metro"), "",
            "## By discovery source", "", table(Counter(o.primary_source for o in orgs), "Source"), "",
            "## ARN status", "", table(Counter(o.arn_status for o in orgs), "Status"), "",
            "## Contact provenance (per contact)", "", table(Counter(f"{c.contact_type} · {c.source_key} · {c.verification_status}" for c in contacts), "Type · source · status"), "",
            "## Category / priority", "", table(Counter(o.category for o in orgs), "Category"), "", table(Counter(o.lead_priority for o in orgs), "Priority"), "",
            f"Pending duplicate pairs after detection: **{dups}**", "",
            "## Manual accuracy review sheet (first 25)", "",
            "Open each source URL and record whether name, city, phone/email and category match the source. Do not mark rows you have not checked.", "",
            "| ID | Name | City | ARN status | Contact status | Source URL | Name ✓ | City ✓ | Contact ✓ | Category ✓ |", "|---|---|---|---|---|---|---|---|---|---|",
            *[f"| {o.prospect_code} | {o.name} | {o.city_name or '—'} | {o.arn_status} | {o.contact_status} | {src_url.get(o.id) or o.website or '—'} |  |  |  |  |" for o in sample], "",
            f"Full export with Source Evidence sheet: `{Path(xlsx.file_path).name}` (stored in the database: Exports page).",
        ]
    path = out / f"pilot_report_{datetime.now(timezone.utc):%Y%m%d_%H%M}.md"
    path.write_text("\n".join(md), encoding="utf-8")
    print(f"Report written: {path}")


if __name__ == "__main__":
    raise SystemExit(main())
