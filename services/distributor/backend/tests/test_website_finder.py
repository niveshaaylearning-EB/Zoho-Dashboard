"""Finding firms' own websites from their names (no network: DNS and fetching are faked)."""

from sqlalchemy import select

from app.connectors.website import WebsiteResult
from app.enums import JobStatus
from app.jobs import handlers, runner
from app.models import BusinessContact, DiscoveryJob, DistributorRegistration, Organization, SourceEvidence
from app.services import website_finder as wf


def test_guesses_from_the_name():
    got = wf.candidate_domains("Uniwealth Investment Services Private Limited")
    assert got[:3] == ["uniwealthinvestmentservices.com", "uniwealthinvestmentservices.in", "uniwealthinvestmentservices.co.in"]
    assert "uniwealth.in" in got and len(got) <= wf.MAX_GUESSES
    assert wf.candidate_domains("Gupta & Sons") == ["guptasons.com", "guptasons.in", "guptasons.co.in"]
    assert wf.candidate_domains("Pvt Ltd") == []


def _site(text: str, arns=()) -> WebsiteResult:
    r = WebsiteResult(start_url="https://x.in", final_url="https://x.in", reachable=True, corpus=text)
    r.arns = {a: ("", "https://x.in") for a in arns}
    return r


def test_a_site_counts_only_with_proof():
    name = "Uniwealth Investment Services Private Limited"
    assert "ARN" in wf.proof(_site("Welcome", arns=["ARN-12345"]), name, ["arn-12345"])
    assert wf.proof(_site("Uniwealth Investment Services: AMFI registered mutual fund distributor"), name, []) is not None
    assert wf.proof(_site("Uniwealth Investment Services, cloud software for retailers"), name, []) is None  # no MF wording
    assert wf.proof(_site("Uniwealth: mutual fund distributor"), name, []) is None  # not the full name
    assert wf.proof(_site("This domain is for sale! Uniwealth Investment Services mutual fund"), name, []) is None  # parked
    assert wf.proof(_site("Ethix mutual funds"), "Ethix", []) is None  # one short word needs the ARN
    assert wf.proof(_site("Welcome", arns=["ARN-99999"]), name, ["ARN-12345"]) is None  # someone else's ARN
    unreachable = WebsiteResult(start_url="https://x.in")
    assert wf.proof(unreachable, name, ["ARN-1"]) is None


def test_find_websites_job(db, monkeypatch):
    firm = Organization(name="Kaveriwealth Mutual Fund Distributors Pvt Ltd", normalized_name="kaveriwealth mutual fund distributors")
    nosite = Organization(name="Zzqx Finvest Services", normalized_name="zzqx finvest services")
    person = Organization(name="Sunil Tanted", normalized_name="sunil tanted")
    huf = Organization(name="Dilip Kumar HUF", normalized_name="dilip kumar huf")
    db.add_all([firm, nosite, person, huf])
    db.flush()
    db.add(DistributorRegistration(organization_id=firm.id, arn="ARN-777001", registered_name=firm.name,
                                   normalized_name=firm.normalized_name))
    db.commit()

    looked_up: list[str] = []
    monkeypatch.setattr(wf, "resolving", lambda ds: [d for d in ds if (looked_up.append(d) or d == "kaveriwealth.in")])

    def fake_crawl(url, fetcher, max_pages=None):
        r = WebsiteResult(start_url=url, final_url="https://kaveriwealth.in/", reachable=True,
                          corpus="Kaveriwealth: your mutual fund partner. ARN-777001")
        r.arns = {"ARN-777001": ("ARN-777001", url)}
        if max_pages != 1:
            r.emails = {"hello@kaveriwealth.in": "https://kaveriwealth.in/contact"}
        return r
    monkeypatch.setattr(wf, "enrich_website", fake_crawl)
    monkeypatch.setattr(handlers, "enrich_website", fake_crawl)
    monkeypatch.setattr(handlers, "PoliteFetcher", lambda: None)

    job = runner.create_job(db, "find_websites", {"organization_ids": [firm.id, nosite.id, person.id, huf.id]}, user_id=None, start=False)
    runner.run_job(job.id)
    db.expire_all()
    j = db.get(DiscoveryJob, job.id)
    assert j.status == JobStatus.COMPLETED, j.message
    assert "websites found 1" in j.message and "new emails 1" in j.message
    f = db.get(Organization, firm.id)
    assert f.website and "kaveriwealth.in" in f.website
    assert db.scalar(select(BusinessContact.normalized_value).where(BusinessContact.organization_id == firm.id,
                                                                    BusinessContact.contact_type == "email")) == "hello@kaveriwealth.in"
    assert not any(d.startswith(("sunil", "dilip")) for d in looked_up)  # individuals and HUFs are not guessed
    marks = dict(db.execute(select(SourceEvidence.organization_id, SourceEvidence.field_value)
                            .where(SourceEvidence.field_name == "website_search")).all())
    assert marks == {firm.id: "found", nosite.id: "not found"}

    # Each firm is tried once: a second run has nothing left.
    job2 = runner.create_job(db, "find_websites", {"organization_ids": [firm.id, nosite.id, person.id]}, user_id=None, start=False)
    runner.run_job(job2.id)
    db.expire_all()
    assert db.get(DiscoveryJob, job2.id).message == "No firms left to try"
