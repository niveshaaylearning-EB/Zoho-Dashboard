"""Business contact verification.

A contact is never marked verified just because it *looks* valid:
- Format Validated: parses as a valid number / syntactically valid email (+ MX lookup detail)
- Publicly Listed: we hold source evidence that the business published it
- Deliverability Checked: an external deliverability provider confirmed the mailbox
- Manually Confirmed: a person confirmed it (call, reply) and recorded it
"""

from datetime import datetime, timezone

import dns.exception
import dns.resolver
import httpx
from sqlalchemy.orm import Session

from ..config import get_settings
from ..enums import CONTACT_STATUS_RANK, ContactStatus
from ..models import BusinessContact, Organization, VerificationHistory
from . import usage
from .normalization import FREE_MAIL_DOMAINS, normalize_email, normalize_phone, phone_kind

_mx_cache: dict[str, bool | None] = {}


def has_mx(domain: str) -> bool | None:
    """True/False if DNS answered, None if the lookup itself failed (unknown)."""
    if domain in _mx_cache:
        return _mx_cache[domain]
    try:
        dns.resolver.resolve(domain, "MX", lifetime=5)
        result: bool | None = True
    except (dns.resolver.NXDOMAIN, dns.resolver.NoAnswer):
        result = False
    except dns.exception.DNSException:
        result = None
    _mx_cache[domain] = result
    return result


def baseline_status(contact: BusinessContact, check_mx: bool = True) -> tuple[str, dict]:
    """Status derivable without external paid checks."""
    detail: dict = dict(contact.verification_detail or {})
    if contact.contact_type == "phone":
        e164 = normalize_phone(contact.value)
        if not e164:
            return ContactStatus.INVALID, {**detail, "format_valid": False}
        detail.update(format_valid=True, phone_kind=phone_kind(e164))
    elif contact.contact_type == "email":
        email = normalize_email(contact.value)
        if not email:
            return ContactStatus.INVALID, {**detail, "format_valid": False}
        domain = email.split("@", 1)[1]
        detail.update(format_valid=True, free_mail=domain in FREE_MAIL_DOMAINS)
        if check_mx:
            mx = has_mx(domain)
            detail["mx_found"] = mx
            if mx is False:
                return ContactStatus.INVALID, detail
    else:  # person
        return (ContactStatus.PUBLICLY_LISTED if contact.is_public and contact.source_url else ContactStatus.UNVERIFIED), detail

    if contact.is_public and contact.source_url:
        return ContactStatus.PUBLICLY_LISTED, detail
    return ContactStatus.FORMAT_VALIDATED, detail


def apply_status(db: Session, contact: BusinessContact, status: str, detail: dict, method: str,
                 evidence: str | None = None, user_id: int | None = None) -> bool:
    """Persist a status change and its history row. Never downgrades a manual confirmation automatically."""
    current = contact.verification_status
    if current == ContactStatus.MANUALLY_CONFIRMED and method != "manual":
        contact.verification_detail = detail
        return False
    if current == ContactStatus.DELIVERABILITY_CHECKED and status in (ContactStatus.PUBLICLY_LISTED, ContactStatus.FORMAT_VALIDATED):
        contact.verification_detail = detail
        return False
    contact.verification_detail = detail
    if status == current:
        return False
    contact.verification_status = status
    contact.verified_at = datetime.now(timezone.utc)
    db.add(VerificationHistory(
        organization_id=contact.organization_id, entity_type="contact", entity_id=contact.id, kind="contact",
        status=status, previous_status=current, method=method, evidence=evidence, source_url=contact.source_url,
        verified_by_id=user_id,
    ))
    return True


def check_email_deliverability(db: Session, email: str) -> tuple[str, dict] | None:
    """ZeroBounce-compatible deliverability check. Returns None when no provider is configured or quota is spent."""
    s = get_settings()
    if not s.email_verifier_api_key:
        return None
    if not usage.within_limit(db, "email_verifier", s.email_verifier_daily_limit):
        return None
    resp = httpx.get(
        "https://api.zerobounce.net/v2/validate",
        params={"api_key": s.email_verifier_api_key, "email": email, "ip_address": ""},
        timeout=20,
    )
    usage.record(db, "email_verifier", 1, 0.008)
    resp.raise_for_status()
    data = resp.json()
    provider_status = data.get("status")
    detail = {"deliverability_provider": "zerobounce", "deliverability_result": provider_status, "sub_status": data.get("sub_status")}
    if provider_status == "valid":
        return ContactStatus.DELIVERABILITY_CHECKED, detail
    if provider_status in ("invalid", "spamtrap", "abuse", "do_not_mail"):
        return ContactStatus.INVALID, detail
    return None  # catch-all/unknown: leave the evidence-based status in place


def verify_contact(db: Session, contact: BusinessContact, use_deliverability: bool = False) -> str:
    status, detail = baseline_status(contact)
    apply_status(db, contact, status, detail, method="automated_format_and_provenance",
                 evidence="Format validation" + (" + source evidence on record" if status == ContactStatus.PUBLICLY_LISTED else ""))
    if use_deliverability and contact.contact_type == "email" and status != ContactStatus.INVALID:
        res = check_email_deliverability(db, contact.normalized_value)
        if res:
            st, d = res
            apply_status(db, contact, st, {**detail, **d}, method="email_deliverability_provider",
                         evidence=f"Provider result: {d.get('deliverability_result')}")
    return contact.verification_status


def refresh_org_contact_status(org: Organization) -> str:
    """Org-level status = best status across its phone/email contacts."""
    best = ContactStatus.UNVERIFIED
    for c in org.contacts:
        if c.contact_type not in ("phone", "email"):
            continue
        if CONTACT_STATUS_RANK[ContactStatus(c.verification_status)] > CONTACT_STATUS_RANK[best]:
            best = ContactStatus(c.verification_status)
    if best == ContactStatus.UNVERIFIED and org.contacts and all(
        c.verification_status == ContactStatus.INVALID for c in org.contacts if c.contact_type in ("phone", "email")
    ):
        best = ContactStatus.INVALID
    org.contact_status = best
    return best
