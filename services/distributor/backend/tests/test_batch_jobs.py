"""The batch jobs read each firm's data from a per-batch cache (services/org_batch.py) and give the same results as
the one-firm-at-a-time path; lead scores are updated in place with the same override rules; the startup file move
is opt-in; background work has connections of its own."""
from contextlib import contextmanager
from datetime import date, timedelta

import pytest
from sqlalchemy import delete, event, func, select

from app import main
from app.config import get_settings
from app.db import background_engine, engine, job_engine, scheduler_engine
from app.enums import ArnStatus, SourceKey
from app.jobs import runner
from app.models import DistributorRegistration, DuplicateCandidate, LeadScore, Organization, ProductSpecialization, StoredFile
from app.services import arn_verification, filestore, review, scoring
from app.services.ingest import RawContactPerson, RawProspect, add_evidence, ingest_prospect
from app.services.org_batch import batches


class _Statements(list):
    def __getitem__(self, i):  # n[0]: how many
        return len(self) if i == 0 else list.__getitem__(self, i)

    def summary(self) -> str:
        from collections import Counter
        return str(Counter(" ".join(s.split()[:4])[:60] for s in self).most_common(12))


@contextmanager
def _count_statements(eng):
    n = _Statements()

    def count(conn, cursor, statement, *_):
        n.append(statement)

    event.listen(eng, "before_cursor_execute", count)
    try:
        yield n
    finally:
        event.remove(eng, "before_cursor_execute", count)


def _firms(db, tag: int, count: int) -> list[int]:
    """`count` varied firms: claimed ARNs (in the directory but unlinked, missing, linked and expired), tied
    products (PMS/AIF), contacts, a second source, and a pending duplicate pair."""
    ids = []
    for i in range(count):
        arn = f"ARN-{tag}{i:03d}"
        kind = i % 5
        org = ingest_prospect(db, RawProspect(
            name=f"Batch Test {tag} Firm {i}", source_key=SourceKey.WEBSITE, source_url=f"https://bt{tag}f{i}.in/contact",
            website=f"https://bt{tag}f{i}.in" if kind != 1 else None, city="Pune",
            phones=[f"+91 98{tag % 100:02d}{i:06d}"] if kind in (0, 2) else [],
            emails=[f"desk@bt{tag}f{i}.in"] if kind in (0, 3) else [],
            persons=[RawContactPerson(f"Partner {i}", "Managing Partner")] if kind == 0 else [],
            claimed_arns=[arn] if kind in (0, 1, 4) else [])).organization
        if kind in (0, 4):  # in the AMFI directory, not yet linked: verify_org links it
            db.add(DistributorRegistration(arn=arn, registered_name=f"BATCH TEST {i}", normalized_name=f"batch test {i}",
                                           arn_status=ArnStatus.VERIFIED_ACTIVE, valid_till=date.today() + timedelta(days=200)))
        if kind == 2:  # linked already, expired
            db.add(DistributorRegistration(arn=arn, registered_name=f"BATCH TEST {i}", normalized_name=f"batch test {i}",
                                           organization_id=org.id, arn_status=ArnStatus.VERIFIED_EXPIRED,
                                           valid_till=date.today() - timedelta(days=5)))
        if kind in (0, 3):
            for p in ("AIF", "PMS", "Mutual Funds"):  # AIF and PMS tie on points: rationale order must be stable
                org.products.append(ProductSpecialization(product=p, confidence=0.8, method="rules", evidence="quote"))
            add_evidence(db, org.id, SourceKey.GOOGLE_PLACES, "name", org.name, "https://maps.google.com/?cid=1")
        ids.append(org.id)
    db.flush()
    db.add(DuplicateCandidate(org_a_id=ids[1], org_b_id=ids[3], score=92.0, reasons=["Similar name"]))
    db.commit()
    return ids


def _snapshot(db, ids):
    db.flush()
    out = {}
    for org in db.scalars(select(Organization).where(Organization.id.in_(ids))):
        cur = db.scalars(select(LeadScore).where(LeadScore.organization_id == org.id, LeadScore.is_current.is_(True))).all()
        assert len(cur) == 1
        s = cur[0]
        out[org.id] = (org.lead_score, org.lead_priority, org.arn_status, org.identity_status, list(org.review_reasons or []),
                       org.pipeline_status, s.total, s.products_score, s.identity_score, s.contact_score, s.activity_score,
                       s.fit_score, s.rationale, s.override_score,
                       sorted(r.id for r in db.scalars(select(DistributorRegistration).where(DistributorRegistration.organization_id == org.id))))
    return out


def test_batched_steps_match_the_one_firm_path_with_far_fewer_statements(db):
    ids = _firms(db, 8871, 60)
    with _count_statements(engine) as batched:
        for orgs, batch in batches(db, ids):  # the jobs' batch size (200)
            for org in orgs:
                arn_verification.verify_org(db, org, batch)
                scoring.compute(db, org, batch)
                review.refresh_review_reasons(db, org, batch)
        db.flush()
    after_batched = _snapshot(db, ids)
    db.commit()
    # The one-firm path from that state must land on exactly the same results (it re-derives everything).
    with _count_statements(engine) as single:
        for oid in ids:
            org = db.get(Organization, oid)
            arn_verification.verify_org(db, org)
            scoring.compute(db, org)
            review.refresh_review_reasons(db, org)
    assert _snapshot(db, ids) == after_batched
    assert any(v[2] == ArnStatus.VERIFIED_ACTIVE for v in after_batched.values())  # links were made
    assert any("Possible duplicate pending review" in v[4] for v in after_batched.values())
    assert single[0] / len(ids) > 8 and batched[0] * 3 < single[0], (batched[0], single[0], batched.summary())
    # SQLite sends INSERT ... RETURNING one row at a time; Postgres batches them. UPDATEs are batched only across
    # neighbouring firms with the same changed columns, and these firms are deliberately all different.
    if engine.dialect.name == "postgresql":
        assert batched[0] / len(ids) < 2, (batched[0], batched.summary())
    db.commit()


def test_verify_arn_job_needs_well_under_two_statements_per_firm(db):
    ids = _firms(db, 8872, 60)
    job = runner.create_job(db, "verify_arn", {"organization_ids": ids}, user_id=None, start=False)
    with _count_statements(job_engine) as n:
        runner.run_job(job.id)
    db.expire_all()
    job = db.get(type(job), job.id)
    assert job.status == "completed" and job.completed_units == len(ids), job.message
    per_firm = n[0] / len(ids)
    assert per_firm < (2 if job_engine.dialect.name == "postgresql" else 4), (n[0], n.summary())
    assert all(db.get(Organization, i).lead_score is not None for i in ids)


def _bare_score(org_id, **kw):
    return LeadScore(organization_id=org_id, total=1, products_score=0, identity_score=0, contact_score=0, activity_score=0,
                     fit_score=1, rationale=[], **kw)


def test_rescore_adds_a_row_and_keeps_history(db):
    org = db.get(Organization, _firms(db, 8873, 5)[0])
    # history, a stray current row an older version left behind, and the real current row
    hist, stray, newer = (_bare_score(org.id, is_current=c) for c in (False, True, True))
    for row in (hist, stray, newer):
        db.add(row)
        db.flush()
    first = scoring.compute(db, org)
    second = scoring.compute(db, org)
    for orgs, batch in batches(db, [org.id]):
        third = scoring.compute(db, orgs[0], batch)
    db.flush()
    # as before the move to PostgreSQL: every re-score is a new row; earlier rows stay, no longer current
    assert len({id(first), id(second), id(third)}) == 3
    assert db.scalar(select(func.count()).select_from(LeadScore).where(LeadScore.organization_id == org.id)) == 6
    current = db.scalars(select(LeadScore).where(LeadScore.organization_id == org.id, LeadScore.is_current.is_(True))).all()
    assert current == [third]
    assert hist.total == 1 and not hist.is_current and not stray.is_current and not newer.is_current
    assert third.total == org.lead_score
    db.commit()


def test_overrides_survive_rescoring_until_cleared(db):
    org = db.get(Organization, _firms(db, 8874, 5)[0])
    scoring.compute(db, org)
    scoring.set_override(db, org, 91, "Known partner via referral", user_id=1)
    assert scoring.compute(db, org).override_score == 91 and org.lead_score == 91
    for orgs, batch in batches(db, [org.id]):
        scoring.compute(db, orgs[0], batch)
    db.flush()
    assert org.lead_score == 91
    scoring.set_override(db, org, None, "", user_id=1)
    s = scoring.compute(db, org)
    assert s.override_score is None and org.lead_score == s.total
    assert db.scalar(select(func.count()).select_from(LeadScore).where(
        LeadScore.organization_id == org.id, LeadScore.override_score.is_not(None))) == 0
    # As before: the latest override on record is carried by the current row, even one left on another row.
    db.add(_bare_score(org.id, is_current=False, override_score=77, override_reason="Older version's row"))
    db.flush()
    for orgs, batch in batches(db, [org.id]):
        assert scoring.compute(db, orgs[0], batch).override_score == 77
    db.flush()
    assert org.lead_score == 77
    db.commit()


def test_startup_moves_legacy_files_only_when_storage_dir_is_set(db, monkeypatch, tmp_path):
    storage = tmp_path / "legacy"
    (storage / "exports").mkdir(parents=True)
    (storage / "exports" / "prospects_old_report.xlsx").write_bytes(b"old report")
    s = get_settings()
    monkeypatch.setattr(s, "storage_dir", storage)
    monkeypatch.delenv("STORAGE_DIR", raising=False)
    assert main.move_legacy_files(s) is None  # e.g. a deleted report must not come back on restart
    assert not filestore.exists(db, "exports/prospects_old_report.xlsx")
    monkeypatch.setenv("STORAGE_DIR", str(storage))
    try:
        assert main.move_legacy_files(s)["files"] == 1
        assert filestore.exists(db, "exports/prospects_old_report.xlsx")
    finally:
        db.execute(delete(StoredFile).where(StoredFile.key == "exports/prospects_old_report.xlsx"))
        db.commit()


def test_background_work_has_connections_of_its_own():
    if engine.dialect.name != "postgresql":
        assert background_engine is engine and job_engine is engine and scheduler_engine is engine  # SQLite: one engine
        return
    assert (engine.pool.size(), engine.pool._max_overflow, engine.pool._timeout) == (get_settings().database_pool_size, 0, 30)
    assert len({id(engine), id(job_engine), id(background_engine), id(scheduler_engine)}) == 4
    assert (job_engine.pool.size(), job_engine.pool._max_overflow, job_engine.pool._timeout) == (3, 0, 900)
    assert (background_engine.pool.size(), background_engine.pool._max_overflow, background_engine.pool._timeout) == (1, 0, 900)
    assert (scheduler_engine.pool.size(), scheduler_engine.pool._max_overflow, scheduler_engine.pool._timeout) == (1, 0, 900)
    total = engine.pool.size() + job_engine.pool.size() + background_engine.pool.size() + scheduler_engine.pool.size()
    assert total <= 8, total


@pytest.fixture(autouse=True)
def _no_external_feed(monkeypatch):
    monkeypatch.setattr(get_settings(), "arn_feed_url", None)
