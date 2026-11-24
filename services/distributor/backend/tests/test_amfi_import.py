import io
from datetime import date, timedelta

import pandas as pd
from sqlalchemy import select

from app.enums import ArnStatus
from app.models import BusinessContact, DistributorRegistration, Organization, VerificationHistory
from app.services.amfi_import import import_amfi_file
from app.services.ingest import RawProspect, ingest_prospect


def _xlsx(rows: list[dict]) -> bytes:
    buf = io.BytesIO()
    with pd.ExcelWriter(buf, engine="openpyxl") as xw:
        pd.DataFrame([["Association of Mutual Funds in India - Distributor List"]]).to_excel(xw, index=False, header=False, startrow=0)
        pd.DataFrame(rows).to_excel(xw, index=False, startrow=2)
    return buf.getvalue()


FUTURE = (date.today() + timedelta(days=400)).strftime("%d-%b-%Y")
PAST = (date.today() - timedelta(days=30)).strftime("%d-%b-%Y")


def test_assisted_import_creates_registrations_and_prospects(db):
    content = _xlsx([
        {"ARN": "ARN-500001", "ARN Holder's Name": "PINNACLE WEALTH ADVISORS PVT LTD", "Address": "Nariman Point, Mumbai 400021",
         "Pin": "400021", "Email": "ops@pinnaclewealth.in", "City": "Mumbai", "Telephone (R)": "022-23456789",
         "Telephone (O)": "022-22041234", "ARN Valid Till": FUTURE, "ARN valid from": "01-Jan-2015", "KYD Compliant": "Yes", "EUIN": ""},
        {"ARN": "ARN-500002", "ARN Holder's Name": "SURESH KUMAR MEHTA", "Address": "Andheri East, Mumbai", "Pin": "400069",
         "Email": "sureshmehta@gmail.com", "City": "Mumbai", "Telephone (R)": "9820099999", "Telephone (O)": "",
         "ARN Valid Till": PAST, "ARN valid from": "01-Jan-2012", "KYD Compliant": "Yes", "EUIN": "E123456"},
        {"ARN": "ARN-500001", "ARN Holder's Name": "PINNACLE WEALTH ADVISORS PVT LTD", "Address": "", "Pin": "", "Email": "",
         "City": "Mumbai", "Telephone (R)": "", "Telephone (O)": "", "ARN Valid Till": FUTURE, "ARN valid from": "", "KYD Compliant": "", "EUIN": ""},
    ])
    s = import_amfi_file(db, content, "amfi_mumbai.xlsx", user_id=1)
    assert s["registrations_created"] == 2 and s["prospects_created"] == 2
    assert s["duplicates_in_file"] == ["ARN-500001"]
    assert "phone_residence" in s["column_mapping"]

    active = db.scalar(select(DistributorRegistration).where(DistributorRegistration.arn == "ARN-500001"))
    expired = db.scalar(select(DistributorRegistration).where(DistributorRegistration.arn == "ARN-500002"))
    assert active.arn_status == ArnStatus.VERIFIED_ACTIVE and active.holder_type == "non_individual"
    assert expired.arn_status == ArnStatus.VERIFIED_EXPIRED and expired.holder_type == "individual"
    org = db.get(Organization, active.organization_id)
    assert org.arn_status == ArnStatus.VERIFIED_ACTIVE and org.city_name == "Mumbai and Navi Mumbai"

    # Residence phone numbers are never imported; individual holder contacts are marked as such.
    ind = db.get(Organization, expired.organization_id)
    assert not [c for c in ind.contacts if c.contact_type == "phone"]
    assert all(c.data_subject == "individual_professional" for c in ind.contacts)
    assert db.scalar(select(VerificationHistory).where(VerificationHistory.entity_id == active.id, VerificationHistory.kind == "arn"))

    # Re-import is idempotent for prospects.
    s2 = import_amfi_file(db, content, "amfi_mumbai.xlsx", user_id=1)
    assert s2["prospects_created"] == 0 and s2["prospects_matched"] == 2 and s2["registrations_updated"] == 2


def test_import_links_website_claimed_arn_and_suspended_list(db):
    claimed = ingest_prospect(db, RawProspect(name="Nova Capital Advisors", source_key="company_website",
                                              source_url="https://novacap.in", website="https://novacap.in",
                                              claimed_arns=["ARN 600700"], city="Pune")).organization
    assert claimed.arn_status == ArnStatus.PENDING
    content = _xlsx([{"ARN": "600700", "ARN Holder's Name": "NOVA CAPITAL ADVISORS", "City": "Pune", "ARN Valid Till": FUTURE}])
    import_amfi_file(db, content, "pune.xlsx", user_id=1, create_prospects=False)
    db.refresh(claimed)
    assert claimed.arn_status == ArnStatus.VERIFIED_ACTIVE

    sus = _xlsx([{"ARN": "ARN-600700", "Remarks": "Terminated w.e.f. 01-Jul-2026"}])
    s = import_amfi_file(db, sus, "suspended.xlsx", user_id=1, mode="suspended")
    assert s["status_changes"] == 1
    db.refresh(claimed)
    assert claimed.arn_status == ArnStatus.SUSPENDED


def test_missing_arn_column_is_reported(db):
    content = _xlsx([{"Name": "X", "City": "Pune"}])
    s = import_amfi_file(db, content, "bad.xlsx", user_id=1, dry_run=True)
    assert s["errors"] and "ARN" in s["errors"][0]
