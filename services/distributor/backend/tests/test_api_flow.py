import io

import pandas as pd

from tests.conftest import make_user


def _create(client, h, **kw):
    body = {"name": "Flow Test Advisors", "website": "flowtestadvisors.in", "phone": "+91 99300 11223",
            "email": "hi@flowtestadvisors.in", "city": "Pune", "source_url": "https://flowtestadvisors.in/contact"}
    body.update(kw)
    r = client.post("/api/prospects", headers=h, json=body)
    assert r.status_code == 200, r.text
    return r.json()["id"]


def test_review_gate_pipeline_and_suppression(client, admin_headers):
    oid = _create(client, admin_headers)
    # Outreach is blocked until the record is approved in the verification queue.
    r = client.patch(f"/api/prospects/{oid}", headers=admin_headers, json={"pipeline_status": "Contacted"})
    assert r.status_code == 409 and "Verification Queue" in r.json()["detail"]

    r = client.post(f"/api/verification/{oid}/review", headers=admin_headers, json={"action": "approve", "notes": "Checked website"})
    assert r.status_code == 200 and r.json()["pipeline_status"] == "Ready for Outreach"

    r = client.post(f"/api/prospects/{oid}/activities", headers=admin_headers,
                    json={"activity_type": "call", "note": "Intro call", "to_status": "Contacted"})
    assert r.status_code == 200 and r.json()["pipeline_status"] == "Contacted"

    # Adding the email to the suppression list flags the prospect and blocks further outreach.
    r = client.post("/api/suppression", headers=admin_headers, json={"kind": "email", "value": "HI@flowtestadvisors.in", "reason": "Opt-out by email"})
    assert r.status_code == 200 and r.json()["affected_prospects"] == 1
    r = client.post(f"/api/prospects/{oid}/activities", headers=admin_headers, json={"activity_type": "call", "note": "again"})
    assert r.status_code == 409

    detail = client.get(f"/api/prospects/{oid}", headers=admin_headers).json()
    assert detail["prospect"]["do_not_contact"] and detail["prospect"]["pipeline_status"] == "Do Not Contact"
    assert detail["suppression_reasons"]
    assert any(e["field"] == "name" and e["url"] for e in detail["evidence"])  # provenance is recorded

    # Exports exclude suppressed records by default and always carry source + timestamps.
    r = client.post("/api/exports", headers=admin_headers, json={"export_type": "all", "file_format": "xlsx", "city_id": None})
    eid = r.json()["id"]
    f = client.get(f"/api/exports/{eid}/download", headers=admin_headers)
    sheets = pd.read_excel(io.BytesIO(f.content), sheet_name=None)
    assert {"Prospects", "Source Evidence", "About"} <= set(sheets)
    df = sheets["Prospects"]
    assert "Flow Test Advisors" not in set(df["Company / Distributor Name"])
    assert {"Source Name", "Source URL", "Last Verified Date", "Export Generated At (UTC)"} <= set(df.columns)


def test_role_permissions(client, admin_headers):
    rm = make_user(client, admin_headers, "rm1@niveshaay.com", "rm")
    viewer = make_user(client, admin_headers, "viewer1@niveshaay.com", "viewer")
    oid = _create(client, admin_headers, name="Role Test Wealth", website="roletestwealth.in", phone="+91 99300 44556",
                  email="a@roletestwealth.in", source_url="https://roletestwealth.in")

    assert client.post("/api/jobs", headers=viewer["headers"], json={"job_type": "score"}).status_code == 403
    assert client.post("/api/exports", headers=viewer["headers"], json={"export_type": "all"}).status_code == 403
    assert client.patch(f"/api/prospects/{oid}", headers=rm["headers"], json={"remarks": "x"}).status_code == 403  # not assigned

    assert client.patch(f"/api/prospects/{oid}", headers=admin_headers, json={"assigned_rm_id": rm["id"]}).status_code == 200
    assert client.patch(f"/api/prospects/{oid}", headers=rm["headers"], json={"remarks": "Spoke to office"}).status_code == 200
    assert client.patch(f"/api/prospects/{oid}", headers=rm["headers"], json={"category": "PMS Distributor"}).status_code == 403
    mine = client.get("/api/prospects?mine=true", headers=rm["headers"]).json()
    assert [p["id"] for p in mine["items"]] == [oid]
    # RM exports are forced to their own records.
    r = client.post("/api/exports", headers=rm["headers"], json={"export_type": "all"})
    assert r.status_code == 200 and r.json()["rows"] == 1


def test_score_override_requires_reason_and_bulk_update(client, admin_headers):
    oid = _create(client, admin_headers, name="Override Co", website="overrideco.in", phone="+91 99300 77889",
                  email="x@overrideco.in", source_url="https://overrideco.in")
    assert client.post(f"/api/prospects/{oid}/score-override", headers=admin_headers, json={"score": 90, "reason": ""}).status_code == 400
    r = client.post(f"/api/prospects/{oid}/score-override", headers=admin_headers, json={"score": 90, "reason": "Strategic referral"})
    assert r.json() == {"lead_score": 90, "lead_priority": "High Priority"}

    r = client.post("/api/prospects/bulk-update", headers=admin_headers,
                    json={"ids": [oid, 999999], "changes": {"remarks": "Bulk note", "products": ["PMS", "AIF"]}})
    assert r.json()["updated"] == 1 and "999999" in {str(k) for k in r.json()["errors"]}
    detail = client.get(f"/api/prospects/{oid}", headers=admin_headers).json()
    assert sorted(detail["prospect"]["products"]) == ["AIF", "PMS"] and detail["prospect"]["remarks"] == "Bulk note"


def test_csv_import_requires_source_url(client, admin_headers):
    csv = "name,website,city,source_url\nGood Row Advisors,goodrow.in,Chennai,https://goodrow.in\nNo Source Co,nosource.in,Chennai,\n"
    r = client.post("/api/imports/prospects", headers=admin_headers, files={"file": ("p.csv", csv, "text/csv")},
                    data={"source": "linkedin_manual_import"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["created"] == 1 and len(body["errors"]) == 1


def test_outreach_approval_is_compliance_only(client, admin_headers):
    mgr = make_user(client, admin_headers, "mgr1@niveshaay.com", "manager")
    assert client.put("/api/settings/outreach", headers=mgr["headers"], json={"bulk_outreach_enabled": True}).status_code == 403
    comp = make_user(client, admin_headers, "comp1@niveshaay.com", "compliance")
    r = client.put("/api/settings/outreach", headers=comp["headers"], json={"bulk_outreach_enabled": True})
    assert r.status_code == 200 and r.json()["approved_by"] == "comp1@niveshaay.com"
