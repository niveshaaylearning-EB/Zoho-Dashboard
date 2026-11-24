"""Job engine tests using a fake Places connector (no network, no credentials)."""

from sqlalchemy import select

from app.connectors.google_places import PlacesPage
from app.enums import JobStatus, SourceKey
from app.jobs import handlers, runner
from app.models import DiscoveryJob, JobEvent, Organization
from app.services.ingest import RawProspect


class FakePlaces:
    calls: list[tuple[str, str | None]] = []

    def __init__(self, *a, **k):
        pass

    def search(self, query, token=None):
        FakePlaces.calls.append((query, token))
        slug = abs(hash(query)) % 10_000
        page = int(token or 0)
        prospects = [RawProspect(name=f"Fake Firm {slug}-{page}-{i}", source_key=SourceKey.GOOGLE_PLACES,
                                 source_url=f"https://maps.google.com/?cid={slug}{page}{i}", google_place_id=f"pid-{slug}-{page}-{i}",
                                 address="MG Road, Bengaluru 560001", city="Bengaluru", business_status="OPERATIONAL",
                                 content_ttl_days=30) for i in range(2)]
        return PlacesPage(prospects, str(page + 1) if page == 0 else None, len(prospects))


def _job(db, params) -> int:
    job = runner.create_job(db, "discovery", params, user_id=None, start=False)
    return job.id


def test_discovery_job_runs_with_checkpoints(db, monkeypatch):
    monkeypatch.setattr(handlers, "GooglePlacesConnector", FakePlaces)
    from app.models import City

    blr = db.scalar(select(City).where(City.name == "Bengaluru"))
    jid = _job(db, {"sources": ["google_places"], "city_ids": [blr.id], "keywords": ["PMS Distributor", "AIF Distributor"]})
    runner.run_job(jid)
    db.expire_all()
    job = db.get(DiscoveryJob, jid)
    assert job.status == JobStatus.COMPLETED, job.message
    assert job.total_units == 2 and job.completed_units == 2
    assert job.records_created == 8 and job.api_calls == 4  # 2 keywords x 2 pages x 2 results
    assert job.estimated_cost_usd > 0
    orgs = db.scalars(select(Organization).where(Organization.first_job_id == jid)).all()
    assert len(orgs) == 8 and all(o.lead_score is not None and o.city_name == "Bengaluru" for o in orgs)

    # Re-running the same discovery finds the same places and creates nothing new.
    jid2 = _job(db, {"sources": ["google_places"], "city_ids": [blr.id], "keywords": ["PMS Distributor"]})
    runner.run_job(jid2)
    db.expire_all()
    job2 = db.get(DiscoveryJob, jid2)
    assert job2.records_created == 0 and job2.duplicates_found == 4


def test_pause_and_resume_from_checkpoint(db, monkeypatch):
    monkeypatch.setattr(handlers, "GooglePlacesConnector", FakePlaces)
    from app.models import City

    pune = db.scalar(select(City).where(City.name == "Pune"))
    jid = _job(db, {"sources": ["google_places"], "city_ids": [pune.id], "keywords": ["Wealth Advisory Firm", "Financial Planning Firm"]})

    original = runner.JobContext.checkpoint_and_check
    state = {"n": 0}

    def pause_after_first(self):
        state["n"] += 1
        if state["n"] == 1:
            self.db.query(DiscoveryJob).filter(DiscoveryJob.id == self.job_id).update({"status": JobStatus.PAUSE_REQUESTED})
            self.db.commit()
            self.db.refresh(self.job)
        return original(self)

    monkeypatch.setattr(runner.JobContext, "checkpoint_and_check", pause_after_first)
    runner.run_job(jid)
    db.expire_all()
    job = db.get(DiscoveryJob, jid)
    assert job.status == JobStatus.PAUSED
    assert job.checkpoint.get("page_no") == 1 and job.checkpoint.get("unit_index") == 0
    created_before = job.records_created

    monkeypatch.setattr(runner.JobContext, "checkpoint_and_check", original)
    job.status = JobStatus.QUEUED
    db.commit()
    runner.run_job(jid)
    db.expire_all()
    job = db.get(DiscoveryJob, jid)
    assert job.status == JobStatus.COMPLETED
    assert job.records_created == 8 and created_before == 2  # no page fetched twice
    assert db.scalar(select(JobEvent).where(JobEvent.job_id == jid, JobEvent.message.like("Job resumed%")))


def test_missing_credentials_reported_not_faked(db):
    jid = _job(db, {"sources": ["google_places", "search_api"], "keywords": ["x"], "query_templates": ["y {city}"]})
    runner.run_job(jid)
    db.expire_all()
    job = db.get(DiscoveryJob, jid)
    assert job.status == JobStatus.COMPLETED and job.records_created == 0 and job.api_calls == 0
    msgs = [e.message for e in db.scalars(select(JobEvent).where(JobEvent.job_id == jid, JobEvent.level == "error"))]
    assert any("GOOGLE_PLACES_API_KEY" in m for m in msgs) and any("BRAVE_SEARCH_API_KEY" in m for m in msgs)


def test_stop_request(db):
    jid = _job(db, {"sources": ["google_places"]})
    job = db.get(DiscoveryJob, jid)
    runner.request_stop(db, job)
    assert job.status == JobStatus.STOPPED
