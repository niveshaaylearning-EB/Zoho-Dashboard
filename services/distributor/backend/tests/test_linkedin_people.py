"""LinkedIn people (Apify + Claude). No network and no credentials: a fake Apify client, Claude off or faked."""

import json

import httpx
import pytest
from sqlalchemy import select

from app.connectors import apify_linkedin
from app.connectors.apify_linkedin import ApifyError, ApifyLinkedIn, BudgetExceeded, RunResult
from app.enums import SourceKey
from app.jobs import runner
from app.models import BusinessContact, DiscoveryJob, JobEvent, Organization, SourceEvidence
from app.services import linkedin_people as lp
from app.services.ingest import RawProspect, ingest_prospect
from tests.conftest import make_user


# ------------------------------------------------------------------ fakes

def _company(name, slug, cid, city="Surat, Gujarat", industry="Financial Services"):
    return {"name": name, "linkedinUrl": f"https://www.linkedin.com/company/{slug}/", "id": cid, "universalName": slug,
            "location": {"linkedinText": city}, "industry": industry, "followers": 120}


def _person(first, last, title, cid, city="Surat, Gujarat, India", years=3):
    return {"firstName": first, "lastName": last, "linkedinUrl": f"https://www.linkedin.com/in/{first.lower()}-{last.lower()}?trk=x",
            "location": {"linkedinText": city},
            "currentPositions": [{"companyId": str(cid), "companyName": "Somewhere", "title": title, "current": True,
                                  "tenureAtCompany": {"numYears": years}}]}


class FakeApify:
    def __init__(self, companies=None, people=None, fail=None):
        self.companies, self.people, self.fail = companies or [], people or [], fail
        self.calls: list[tuple] = []

    def search_companies(self, query, max_items=5):
        self.calls.append(("companies", query))
        if self.fail == "companies":
            raise ApifyError("boom", 0.004)
        return RunResult(items=self.companies, cost_usd=0.008)

    def company_employees(self, url, titles, max_items):
        self.calls.append(("people", url, max_items, tuple(titles)))
        if self.fail == "budget":
            raise BudgetExceeded("This month's Apify budget doesn't cover it")
        return RunResult(items=self.people, cost_usd=0.035)


ANUPAM_PEOPLE = [
    _person("Ravi", "Shah", "Founder & CEO", 111, years=12),
    _person("Priya", "Mehta", "Senior Relationship Manager", 111),
    _person("Amit", "Patel", "HR Executive", 111),
    _person("Neha", "Desai", "Head of Sales", 999),  # works somewhere else now
    {"firstName": "LinkedIn", "lastName": "Member", "linkedinUrl": None, "currentPositions": []},
]


def _org(db, name, website=None, city="Surat") -> Organization:
    res = ingest_prospect(db, RawProspect(name=name, source_key=SourceKey.MANUAL, source_url="https://example.org/list",
                                          website=website, city=city))
    db.flush()
    return res.organization


# ------------------------------------------------------------------ rules

def test_role_group_rules():
    assert lp.role_group("Founder & CEO") == "owners"
    assert lp.role_group("Head of Business Development") == "sales"
    assert lp.role_group("Sales Executive") is None  # not senior enough to decide
    assert lp.role_group("Chief Investment Officer") == "investment"
    assert lp.role_group("Senior Relationship Manager") == "wealth"
    assert lp.role_group("HR Executive") is None
    assert lp.role_group("") is None


def test_company_url_only_accepts_linkedin_company_pages():
    assert lp.company_url("linkedin.com/company/Anupam-Wealth/") == "https://www.linkedin.com/company/anupam-wealth"
    assert lp.company_url("https://in.linkedin.com/company/foo?trk=x") == "https://www.linkedin.com/company/foo"
    assert lp.company_url("https://www.linkedin.com/in/someone") is None
    assert lp.company_url("https://evil.example/linkedin.com/company/x") is None
    assert lp.company_url("https://linkedin.com.evil.example/company/x") is None
    assert lp.company_url("javascript:alert(1)//linkedin.com/company/x") is None


def test_rank_decide_and_combine():
    org = Organization(name="Anupam Wealth Pvt Ltd", domain="anupamwealth.com", city_name="Surat")
    ranked = lp.rank_candidates(org, [_company("Anupam Textiles", "anupam-textiles", 222, industry="Textiles"),
                                      _company("Anupam Wealth", "anupamwealth", 111)])
    assert ranked[0]["url"] == "https://www.linkedin.com/company/anupamwealth"
    assert {"website_matches_page", "same_name", "same_city", "financial_industry"} <= set(ranked[0]["signals"])
    chosen, status = lp.decide(ranked)
    assert status == "found" and chosen["company_id"] == "111"

    twin = Organization(name="Shree Investments", city_name="Surat")
    ranked2 = lp.rank_candidates(twin, [_company("Shree Investments", "shree-inv-1", 1), _company("Shree Investments", "shree-inv-2", 2)])
    assert lp.decide(ranked2) == (None, "ambiguous")

    pick = lambda m, c: lp.CompanyPick(match=m, confidence=c, reason="r")  # noqa: E731
    assert lp.combine(ranked, (chosen, "found"), None)[1] == "found"  # Claude off: rules decide
    assert lp.combine(ranked, (chosen, "found"), pick(1, "high"))[1] == "ambiguous"  # disagreement → a person decides
    assert lp.combine(ranked2, (None, "ambiguous"), pick(1, "high"))[:2] == (ranked2[1], "found")  # Claude settles it
    assert lp.combine(ranked2, (None, "ambiguous"), pick(1, "medium"))[1] == "ambiguous"  # but only when sure
    assert lp.combine(ranked, (chosen, "found"), pick(None, "high"))[1] == "ambiguous"
    assert lp.combine([], (None, "not_found"), None)[1] == "not_found"


# ------------------------------------------------------------------ fetching people

def test_fetch_people_keeps_only_relevant_current_staff(db):
    org = _org(db, "Anupam Wealth Pvt Ltd", website="https://anupamwealth.com")
    fake = FakeApify([_company("Anupam Wealth", "anupamwealth", 111)], ANUPAM_PEOPLE)
    res = lp.fetch_people(db, org, fake, None, 8)

    assert res.status == "done" and res.graded_by == "rules" and res.runs == 2
    assert (res.added, res.updated, res.other_company, res.not_relevant) == (2, 0, 1, 2)
    assert res.cost_usd == pytest.approx(0.043)
    assert org.linkedin_url == "https://www.linkedin.com/company/anupamwealth" and org.linkedin_company_id == "111"
    assert org.linkedin_status == "found" and org.linkedin_people_at is not None

    people = {c.person_name: c for c in org.contacts if c.contact_type == "person"}
    assert set(people) == {"Ravi Shah", "Priya Mehta"}
    ravi = people["Ravi Shah"]
    assert ravi.profile_url == "https://www.linkedin.com/in/ravi-shah" and ravi.source_key == SourceKey.LINKEDIN_APIFY
    assert ravi.role_group == "owners" and ravi.designation == "Founder & CEO" and ravi.is_public
    assert people["Priya Mehta"].role_group == "wealth"
    assert db.scalar(select(SourceEvidence).where(SourceEvidence.organization_id == org.id,
                                                  SourceEvidence.field_name == "linkedin_person").limit(1))

    # The block the prospect page shows: approach order first.
    block = lp.linkedin_block(org)
    assert [p["name"] for p in block["people"]] == ["Ravi Shah", "Priya Mehta"]

    # Searching again updates the same people rather than adding them twice; the page isn't searched for again.
    again = lp.fetch_people(db, org, fake, None, 8)
    assert (again.added, again.updated, again.runs) == (0, 2, 1)
    assert [c[0] for c in fake.calls] == ["companies", "people", "people"]


def test_claude_grades_people_from_titles_only(db, monkeypatch):
    org = _org(db, "Kiran Capital Advisors LLP", website="https://kirancapital.in")
    sent: list[str] = []

    def fake_ask(_db, system, content, schema, feature, idle=None):
        sent.append(content)
        if schema is lp.CompanyPick:
            return lp.CompanyPick(match=0, confidence="high", reason="Same name and website, Surat, financial services")
        return lp.PeopleGrades(people=[
            lp.PersonGrade(index=0, group="owners", priority=1, note="Founder: signs partnerships"),
            lp.PersonGrade(index=1, group="wealth", priority=2, note="Senior RM, would champion the product"),
            lp.PersonGrade(index=2, group="not_relevant", priority=3, note="HR"),
        ])

    monkeypatch.setattr(lp, "_ask", fake_ask)
    people = [_person("Ravi", "Kiran", "Founder", 333), _person("Sita", "Rao", "Senior RM", 333), _person("Om", "Jain", "Talent Partner", 333)]
    fake = FakeApify([_company("Kiran Capital Advisors", "kirancapital", 333)], people)
    res = lp.fetch_people(db, org, fake, None, 8)

    assert res.graded_by == "claude" and res.added == 2 and res.not_relevant == 1
    sita = next(c for c in org.contacts if c.person_name == "Sita Rao")
    assert (sita.role_group, sita.role_priority) == ("wealth", 2) and "champion" in sita.role_note
    assert "Claude" in org.linkedin_candidates["decided_by"]
    # Claude was shown titles, tenure and city, never anyone's name.
    blob = "\n".join(sent)
    assert "Senior RM" in blob and "Talent Partner" in blob
    for name in ("Ravi", "Sita", "Rao", "Jain"):
        assert name not in blob


def test_ambiguous_page_waits_for_a_person(db):
    org = _org(db, "Shree Investments", city="Surat")
    fake = FakeApify([_company("Shree Investments", "shree-inv-a", 1), _company("Shree Investments", "shree-inv-b", 2)], ANUPAM_PEOPLE)
    res = lp.fetch_people(db, org, fake, None, 8)
    assert res.status == "needs_company" and org.linkedin_url is None and org.linkedin_status == "ambiguous"
    assert [c[0] for c in fake.calls] == ["companies"]  # no people fetched for a page nobody is sure of

    # A second try doesn't pay for the same search again; it asks for a choice.
    res2 = lp.fetch_people(db, org, fake, None, 8)
    assert res2.status == "needs_company" and len(fake.calls) == 1

    lp.set_company(db, org, "https://www.linkedin.com/company/shree-inv-b/")
    assert org.linkedin_status == "manual" and org.linkedin_company_id == "2"
    with pytest.raises(ValueError):
        lp.set_company(db, org, "https://example.com/company/x")


# ------------------------------------------------------------------ the connector's spend guard

def _mock_apify(month_used, run_status="SUCCEEDED", usage=0.03, seen=None, events=None):
    seen = seen if seen is not None else []
    run = {"id": "run1", "status": run_status, "usageTotalUsd": usage, "defaultDatasetId": "ds1"}
    if events:  # (charged counts, event prices) as Apify reports them on a run
        run["chargedEventCounts"] = events[0]
        run["pricingInfo"] = {"pricingModel": "PAY_PER_EVENT", "pricingPerEvent": {"actorChargeEvents": {
            k: {"eventPriceUsd": v} for k, v in events[1].items()}}}

    def handler(req: httpx.Request):
        seen.append(req)
        p = req.url.path
        if p.endswith("/users/me/limits"):
            return httpx.Response(200, json={"data": {"current": {"monthlyUsageUsd": month_used}, "limits": {"maxMonthlyUsageUsd": 100}}})
        if req.method == "POST" and "/acts/" in p:
            return httpx.Response(201, json={"data": run})
        if req.method == "GET" and p.endswith("/actor-runs/run1"):
            return httpx.Response(200, json={"data": run})
        if p.endswith("/datasets/ds1/items"):
            return httpx.Response(200, json=[{"name": "x"}])
        return httpx.Response(404)

    return ApifyLinkedIn("t", client=httpx.Client(transport=httpx.MockTransport(handler))), seen


def test_connector_caps_every_run_and_refuses_past_the_monthly_budget():
    client, seen = _mock_apify(month_used=0.10)
    res = client.search_companies("anupam wealth", max_items=5)
    assert res.items == [{"name": "x"}] and res.cost_usd == pytest.approx(0.03)
    post = next(r for r in seen if r.method == "POST")
    assert float(post.url.params["maxTotalChargeUsd"]) == pytest.approx(0.05)  # Apify's minimum cap, above this run's most
    assert json.loads(post.content)["maxItems"] == 5

    client, seen = _mock_apify(month_used=4.99)  # $5 budget: $0.01 left, less than a people run can cost
    with pytest.raises(BudgetExceeded):
        client.company_employees("https://www.linkedin.com/company/x", ["Founder"], 8)
    assert not any(r.method == "POST" for r in seen)  # nothing was started

    client, _ = _mock_apify(month_used=0.10, run_status="FAILED", usage=0.02)
    with pytest.raises(ApifyError) as e:
        client.search_companies("x")
    assert e.value.cost_usd == pytest.approx(0.02)  # a failed run's charge is still reported

    # Apify's usage figure can read low just after a run (only the start fee settled yet); the charged
    # events are final, so the cost recorded is never less than them (a real case: $0.001 read, $0.007 settled).
    client, _ = _mock_apify(month_used=0.10, usage=0.001,
                            events=({"apify-actor-start": 1, "short-company": 3}, {"apify-actor-start": 0.001, "short-company": 0.002}))
    assert client.search_companies("x").cost_usd == pytest.approx(0.007)


# ------------------------------------------------------------------ API and roles

def test_api_roles_and_spend_paths(client, admin_headers, monkeypatch):
    viewer = make_user(client, admin_headers, "li-viewer@niveshaay.com", "viewer")
    oid = client.post("/api/prospects", headers=admin_headers, json={
        "name": "Vridhi Wealth Partners", "website": "vridhiwealth.in", "city": "Pune", "source_url": "https://vridhiwealth.in"}).json()["id"]

    # Not configured: clear message, nothing run.
    r = client.post(f"/api/prospects/{oid}/linkedin/people", headers=admin_headers, json={})
    assert r.status_code == 503

    fake = FakeApify([_company("Vridhi Wealth Partners", "vridhiwealth", 555, city="Pune, Maharashtra")],
                     [_person("Asha", "Kulkarni", "Managing Partner", 555, city="Pune")])
    monkeypatch.setattr(apify_linkedin, "configured", lambda: True)
    monkeypatch.setattr(apify_linkedin, "get_client", lambda: fake)
    monkeypatch.setattr(ApifyLinkedIn, "budget", lambda self: {"month_used_usd": 0.1, "month_cap_usd": 5, "remaining_usd": 4.9})

    # Viewers can look but not spend or change anything.
    assert client.get("/api/linkedin/status", headers=viewer["headers"]).status_code == 200
    for path, body in ((f"/api/prospects/{oid}/linkedin/people", {}), (f"/api/prospects/{oid}/linkedin/find-company", None),
                       (f"/api/prospects/{oid}/linkedin/company", {"url": "https://www.linkedin.com/company/x"})):
        assert client.post(path, headers=viewer["headers"], json=body).status_code == 403
    assert fake.calls == []

    r = client.post(f"/api/prospects/{oid}/linkedin/people", headers=admin_headers, json={"groups": ["owners", "bogus"], "max_people": 5})
    assert r.status_code == 200, r.text
    assert r.json()["result"]["added"] == 1 and r.json()["linkedin"]["people"][0]["name"] == "Asha Kulkarni"
    assert fake.calls[-1][2] == 5 and "Founder" in fake.calls[-1][3] and "Wealth Manager" not in fake.calls[-1][3]

    # Searched minutes ago: asks before paying again.
    r = client.post(f"/api/prospects/{oid}/linkedin/people", headers=admin_headers, json={})
    assert r.status_code == 409 and "already searched" in r.json()["detail"]
    assert client.post(f"/api/prospects/{oid}/linkedin/people", headers=admin_headers, json={"max_people": 99}).status_code == 422

    # Out of budget: 402, nothing stored.
    fake.fail = "budget"
    r = client.post(f"/api/prospects/{oid}/linkedin/people", headers=admin_headers, json={"force": True})
    assert r.status_code == 402

    # A pasted address must be a LinkedIn company page.
    r = client.post(f"/api/prospects/{oid}/linkedin/company", headers=admin_headers, json={"url": "https://evil.example/company/x"})
    assert r.status_code == 400

    detail = client.get(f"/api/prospects/{oid}", headers=viewer["headers"]).json()
    assert detail["linkedin"]["url"] == "https://www.linkedin.com/company/vridhiwealth"
    person = next(c for c in detail["contacts"] if c["type"] == "person")
    assert person["profile_url"] == "https://www.linkedin.com/in/asha-kulkarni" and person["role_group"] == "owners"

    # Switched off in Settings: refused.
    assert client.patch("/api/sources/linkedin_apify?is_enabled=false", headers=admin_headers).status_code == 200
    r = client.post(f"/api/prospects/{oid}/linkedin/people", headers=admin_headers, json={"force": True})
    assert r.status_code == 409
    client.patch("/api/sources/linkedin_apify?is_enabled=true", headers=admin_headers)


# ------------------------------------------------------------------ batch job

def test_batch_job_stays_within_its_spend_limit(db, monkeypatch):
    a = _org(db, "Batch Alpha Wealth Pvt Ltd", website="https://batchalpha.in")
    b = _org(db, "Batch Beta Capital LLP", website="https://batchbeta.in")
    for o, score in ((a, 90), (b, 80)):
        o.lead_priority, o.lead_score = "High Priority", score
    db.commit()

    class BatchFake(FakeApify):
        def search_companies(self, query, max_items=5):
            self.calls.append(("companies", query))
            slug = "batchalpha" if "alpha" in query else "batchbeta"
            return RunResult(items=[_company(query.title(), slug, 700 if slug == "batchalpha" else 701)], cost_usd=0.008)

        def company_employees(self, url, titles, max_items):
            self.calls.append(("people", url))
            cid = 700 if "batchalpha" in url else 701
            return RunResult(items=[_person("Dev", f"Owner{cid}", "Director", cid)], cost_usd=0.035)

    fake = BatchFake()
    monkeypatch.setattr(apify_linkedin, "configured", lambda: True)
    monkeypatch.setattr(apify_linkedin, "get_client", lambda: fake)

    # A limit below the most one firm can cost: stops before spending anything.
    job = runner.create_job(db, "linkedin_people", {"organization_ids": [a.id, b.id], "budget_usd": 0.05}, user_id=None, start=False)
    runner.run_job(job.id)
    db.expire_all()
    j = db.get(DiscoveryJob, job.id)
    assert j.status == "completed" and fake.calls == [] and "Batch limit reached" in j.message

    # Enough for both: best score first, people stored, cost counted.
    job = runner.create_job(db, "linkedin_people", {"organization_ids": [a.id, b.id], "budget_usd": 1.0}, user_id=None, start=False)
    runner.run_job(job.id)
    db.expire_all()
    j = db.get(DiscoveryJob, job.id)
    assert j.status == "completed", j.message
    assert [c for c in fake.calls if c[0] == "people"][0][1].endswith("batchalpha")
    assert j.records_created == 2 and j.api_calls == 4 and j.estimated_cost_usd == pytest.approx(0.086)
    assert db.scalar(select(BusinessContact).where(BusinessContact.organization_id == b.id, BusinessContact.person_name == "Dev Owner701"))
    assert db.scalars(select(JobEvent).where(JobEvent.job_id == j.id, JobEvent.source == "linkedin_apify")).all()
