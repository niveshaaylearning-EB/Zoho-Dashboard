"""Optional Zoho CRM push (Leads module) for approved, non-suppressed prospects.

Uses a server-side OAuth refresh token (Zoho self-client). Nothing is pushed automatically;
a manager triggers it per prospect, and the push is audit-logged.
"""

import httpx
from sqlalchemy.orm import Session

from ..config import get_settings
from ..enums import ReviewStatus
from ..models import Organization
from . import audit, governance
from .prospect_query import name_sources, to_row


class ZohoError(Exception):
    pass


def configured() -> bool:
    s = get_settings()
    return bool(s.zoho_client_id and s.zoho_client_secret and s.zoho_refresh_token)


def _access_token() -> str:
    s = get_settings()
    accounts = s.zoho_api_domain.replace("www.zohoapis", "accounts.zoho")
    r = httpx.post(f"{accounts}/oauth/v2/token", params={
        "refresh_token": s.zoho_refresh_token, "client_id": s.zoho_client_id,
        "client_secret": s.zoho_client_secret, "grant_type": "refresh_token"}, timeout=20)
    data = r.json()
    if "access_token" not in data:
        raise ZohoError(f"Zoho token refresh failed: {data.get('error', r.status_code)}")
    return data["access_token"]


def push_lead(db: Session, org: Organization, user_id: int) -> dict:
    if not configured():
        raise ZohoError("Zoho CRM is not configured (ZOHO_CLIENT_ID / ZOHO_CLIENT_SECRET / ZOHO_REFRESH_TOKEN)")
    if org.review_status != ReviewStatus.APPROVED:
        raise ZohoError("Only prospects approved in the Verification Queue can be pushed")
    reasons = governance.is_suppressed(db, org)
    if reasons:
        raise ZohoError("Prospect is suppressed: " + "; ".join(reasons))
    row = to_row(org, name_sources(db, [org.id]).get(org.id))
    person = (row.contact_person or "").split()
    lead = {
        "Company": row.name,
        "Last_Name": person[-1] if person else row.name[:80],
        "First_Name": " ".join(person[:-1]) or None,
        "Designation": row.designation,
        "Phone": row.business_mobile,
        "Email": row.business_email,
        "Website": row.website,
        "City": row.city,
        "State": row.state,
        "Street": row.address,
        "Lead_Source": "Niveshaay Distributor Intelligence",
        "Description": (f"{row.prospect_code} | {row.category} | ARN {row.arn or '-'} ({row.arn_status}) | "
                        f"Products: {', '.join(row.products) or '-'} | Score {row.lead_score} | Source: {row.source_url or row.source_name}"),
    }
    s = get_settings()
    r = httpx.post(f"{s.zoho_api_domain}/crm/v2/Leads/upsert",
                   json={"data": [{k: v for k, v in lead.items() if v}], "duplicate_check_fields": ["Company", "Email"]},
                   headers={"Authorization": f"Zoho-oauthtoken {_access_token()}"}, timeout=30)
    body = r.json()
    if r.status_code >= 400 or body.get("data", [{}])[0].get("status") != "success":
        raise ZohoError(f"Zoho rejected the lead: {str(body)[:300]}")
    zoho_id = body["data"][0]["details"]["id"]
    audit.log(db, "crm.zoho_push", user_id, "organization", org.id, {"zoho_id": zoho_id})
    return {"zoho_id": zoho_id, "action": body["data"][0].get("action")}
