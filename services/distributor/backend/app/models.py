"""Normalized schema.

An Organization is the unit we call a "prospect". It owns locations, registrations (ARNs),
contacts, product specializations and score history. Every stored fact should have at least one
SourceEvidence row pointing at where it came from.
"""

from datetime import date, datetime, timezone

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base, JSONType
from .enums import ArnStatus, ContactStatus, IdentityStatus, JobStatus, PipelineStatus, ReviewStatus, Role


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class User(TimestampMixin, Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(Text, unique=True, nullable=False)
    full_name: Mapped[str] = mapped_column(Text, nullable=False)
    password_hash: Mapped[str] = mapped_column(Text, nullable=False)
    role: Mapped[str] = mapped_column(Text, default=Role.VIEWER, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Verified (by a WhatsApp code) number that login codes are also sent to.
    whatsapp_phone: Mapped[str | None] = mapped_column(Text)
    whatsapp_verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AccessRequest(Base):
    """A first-time @niveshaay.com user asking for an account; an admin approves or rejects it."""
    __tablename__ = "access_requests"
    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(Text, index=True, nullable=False)
    full_name: Mapped[str] = mapped_column(Text, nullable=False)
    note: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, default="pending", nullable=False)  # pending|approved|rejected
    role: Mapped[str | None] = mapped_column(Text)
    decided_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ip: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)


class LoginCode(Base):
    """One-time login / WhatsApp-verification code. Only a hash is stored."""
    __tablename__ = "login_codes"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False)
    purpose: Mapped[str] = mapped_column(Text, nullable=False)  # login | whatsapp
    code_hash: Mapped[str] = mapped_column(Text, nullable=False)
    phone: Mapped[str | None] = mapped_column(Text)
    attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)


class City(TimestampMixin, Base):
    __tablename__ = "cities"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(Text, unique=True, nullable=False)
    state: Mapped[str] = mapped_column(Text, nullable=False)
    target_leads: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    # Suburbs/business districts searched and matched as part of this metro.
    aliases: Mapped[list] = mapped_column(JSONType, default=list, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)


class Organization(TimestampMixin, Base):
    __tablename__ = "organizations"
    id: Mapped[int] = mapped_column(primary_key=True)
    prospect_code: Mapped[str | None] = mapped_column(Text, unique=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    normalized_name: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    website: Mapped[str | None] = mapped_column(Text)
    domain: Mapped[str | None] = mapped_column(Text, index=True)

    city_id: Mapped[int | None] = mapped_column(ForeignKey("cities.id"), index=True)
    city_name: Mapped[str | None] = mapped_column(Text)
    state: Mapped[str | None] = mapped_column(Text)

    category: Mapped[str | None] = mapped_column(Text, index=True)
    categories: Mapped[list] = mapped_column(JSONType, default=list, nullable=False)
    business_model: Mapped[str | None] = mapped_column(Text)
    activity_status: Mapped[str] = mapped_column(Text, default="unknown", nullable=False)
    relevance: Mapped[str | None] = mapped_column(Text)
    relevance_reason: Mapped[str | None] = mapped_column(Text)
    classification_method: Mapped[str | None] = mapped_column(Text)
    classified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    # Separate verification dimensions (spec section 5).
    arn_status: Mapped[str] = mapped_column(Text, default=ArnStatus.PENDING, nullable=False, index=True)
    identity_status: Mapped[str] = mapped_column(Text, default=IdentityStatus.UNVERIFIED, nullable=False)
    contact_status: Mapped[str] = mapped_column(Text, default=ContactStatus.UNVERIFIED, nullable=False, index=True)
    outreach_basis: Mapped[str] = mapped_column(Text, default="Not assessed", nullable=False)
    last_verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    review_status: Mapped[str] = mapped_column(Text, default=ReviewStatus.PENDING, nullable=False, index=True)
    review_reasons: Mapped[list] = mapped_column(JSONType, default=list, nullable=False)
    review_notes: Mapped[str | None] = mapped_column(Text)

    lead_score: Mapped[int | None] = mapped_column(Integer, index=True)
    lead_priority: Mapped[str | None] = mapped_column(Text, index=True)

    pipeline_status: Mapped[str] = mapped_column(Text, default=PipelineStatus.NEW, nullable=False, index=True)
    assigned_rm_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), index=True)
    last_contacted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    next_follow_up_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    remarks: Mapped[str | None] = mapped_column(Text)
    do_not_contact: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # WhatsApp business-initiated messages need the recipient's opt-in (Meta policy); recorded with who/how.
    whatsapp_opt_in_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    whatsapp_opt_in_source: Mapped[str | None] = mapped_column(Text)

    merged_into_id: Mapped[int | None] = mapped_column(ForeignKey("organizations.id"), index=True)
    first_job_id: Mapped[int | None] = mapped_column(ForeignKey("discovery_jobs.id"))
    primary_source: Mapped[str | None] = mapped_column(Text, index=True)

    # The firm's LinkedIn company page (services/linkedin_people.py). Status: found (matched
    # automatically), manual (set by a person), ambiguous (several close matches, in
    # linkedin_candidates, for a person to choose), not_found.
    linkedin_url: Mapped[str | None] = mapped_column(Text)
    linkedin_company_id: Mapped[str | None] = mapped_column(Text)
    linkedin_status: Mapped[str | None] = mapped_column(Text, index=True)
    linkedin_candidates: Mapped[list | None] = mapped_column(JSONType)
    linkedin_checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    linkedin_people_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)

    # In id order, so a firm's collections read the same whether loaded for one firm or for a batch of firms
    # (the batch jobs load them for 200 firms at a time); ties in scoring rationale follow this order.
    locations: Mapped[list["BusinessLocation"]] = relationship(back_populates="organization", cascade="all, delete-orphan",
                                                               order_by="BusinessLocation.id")
    contacts: Mapped[list["BusinessContact"]] = relationship(back_populates="organization", cascade="all, delete-orphan",
                                                             order_by="BusinessContact.id")
    registrations: Mapped[list["DistributorRegistration"]] = relationship(back_populates="organization",
                                                                          order_by="DistributorRegistration.id")
    products: Mapped[list["ProductSpecialization"]] = relationship(back_populates="organization", cascade="all, delete-orphan",
                                                                   order_by="ProductSpecialization.id")
    assigned_rm: Mapped["User | None"] = relationship(foreign_keys=[assigned_rm_id])

    __table_args__ = (
        Index("ix_org_name_city", "normalized_name", "city_id"),
        CheckConstraint("lead_score IS NULL OR (lead_score BETWEEN 0 AND 100)", name="ck_org_lead_score"),
        CheckConstraint("merged_into_id IS NULL OR merged_into_id <> id", name="ck_org_not_self_merged"),
    )


class BusinessLocation(TimestampMixin, Base):
    __tablename__ = "business_locations"
    id: Mapped[int] = mapped_column(primary_key=True)
    organization_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True, nullable=False)
    address: Mapped[str | None] = mapped_column(Text)
    normalized_address: Mapped[str | None] = mapped_column(Text)
    city: Mapped[str | None] = mapped_column(Text)
    state: Mapped[str | None] = mapped_column(Text)
    pincode: Mapped[str | None] = mapped_column(Text)
    # Google place IDs may be stored indefinitely under Maps Platform terms.
    google_place_id: Mapped[str | None] = mapped_column(Text, unique=True)
    maps_url: Mapped[str | None] = mapped_column(Text)
    business_status: Mapped[str | None] = mapped_column(Text)
    is_primary: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # Places-derived content (address etc.) must be refreshed or removed after this time.
    places_content_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)

    organization: Mapped[Organization] = relationship(back_populates="locations")


class DistributorRegistration(TimestampMixin, Base):
    """An official ARN registration record, created only from official/licensed sources."""

    __tablename__ = "distributor_registrations"
    id: Mapped[int] = mapped_column(primary_key=True)
    organization_id: Mapped[int | None] = mapped_column(ForeignKey("organizations.id", ondelete="SET NULL"), index=True)
    arn: Mapped[str] = mapped_column(Text, unique=True, nullable=False)
    registered_name: Mapped[str] = mapped_column(Text, nullable=False)
    normalized_name: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    holder_type: Mapped[str] = mapped_column(Text, default="unknown", nullable=False)
    arn_status: Mapped[str] = mapped_column(Text, default=ArnStatus.PENDING, nullable=False, index=True)
    valid_from: Mapped[date | None] = mapped_column(Date)
    valid_till: Mapped[date | None] = mapped_column(Date)
    kyd_compliant: Mapped[str | None] = mapped_column(Text)
    euin: Mapped[str | None] = mapped_column(Text)
    address: Mapped[str | None] = mapped_column(Text)
    city: Mapped[str | None] = mapped_column(Text, index=True)
    state: Mapped[str | None] = mapped_column(Text)
    pincode: Mapped[str | None] = mapped_column(Text)
    verification_source: Mapped[str | None] = mapped_column(Text)
    verification_evidence: Mapped[str | None] = mapped_column(Text)
    last_verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    suspended_reason: Mapped[str | None] = mapped_column(Text)

    organization: Mapped[Organization | None] = relationship(back_populates="registrations")


class BusinessContact(TimestampMixin, Base):
    __tablename__ = "business_contacts"
    id: Mapped[int] = mapped_column(primary_key=True)
    organization_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True, nullable=False)
    contact_type: Mapped[str] = mapped_column(Text, nullable=False)  # phone | email | person
    value: Mapped[str] = mapped_column(Text, nullable=False)
    normalized_value: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    person_name: Mapped[str | None] = mapped_column(Text)
    designation: Mapped[str | None] = mapped_column(Text)
    is_public: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # "business" for firm-level details; "individual_professional" for details of an individual
    # ARN holder published in an official directory (needs extra care before outreach).
    data_subject: Mapped[str] = mapped_column(Text, default="business", nullable=False)
    verification_status: Mapped[str] = mapped_column(Text, default=ContactStatus.UNVERIFIED, nullable=False)
    verification_detail: Mapped[dict] = mapped_column(JSONType, default=dict, nullable=False)
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    source_key: Mapped[str | None] = mapped_column(Text)
    source_url: Mapped[str | None] = mapped_column(Text)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    # A person's LinkedIn profile, when they were found there (or matched to someone found there).
    profile_url: Mapped[str | None] = mapped_column(Text)
    # For people: which kind of role they hold (owners | sales | investment | wealth), who to approach
    # first at the firm (1 = first) and why: from Claude, or the title rules when Claude isn't used.
    role_group: Mapped[str | None] = mapped_column(Text)
    role_priority: Mapped[int | None] = mapped_column(Integer)
    role_note: Mapped[str | None] = mapped_column(Text)

    organization: Mapped[Organization] = relationship(back_populates="contacts")

    __table_args__ = (
        UniqueConstraint("organization_id", "contact_type", "normalized_value", name="uq_contact_per_org"),
        CheckConstraint("contact_type IN ('phone','email','person')", name="ck_contact_type"),
    )


class ProductSpecialization(TimestampMixin, Base):
    __tablename__ = "product_specializations"
    id: Mapped[int] = mapped_column(primary_key=True)
    organization_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True, nullable=False)
    product: Mapped[str] = mapped_column(Text, nullable=False)
    confidence: Mapped[float] = mapped_column(Float, default=0.5, nullable=False)
    evidence: Mapped[str | None] = mapped_column(Text)
    source_url: Mapped[str | None] = mapped_column(Text)
    method: Mapped[str] = mapped_column(Text, default="rules", nullable=False)  # ai | rules | manual

    organization: Mapped[Organization] = relationship(back_populates="products")

    __table_args__ = (UniqueConstraint("organization_id", "product", name="uq_product_per_org"),)


class DataSource(TimestampMixin, Base):
    __tablename__ = "data_sources"
    id: Mapped[int] = mapped_column(primary_key=True)
    key: Mapped[str] = mapped_column(Text, unique=True, nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    terms_url: Mapped[str | None] = mapped_column(Text)
    is_enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    requires_credentials: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    compliance_notes: Mapped[str | None] = mapped_column(Text)


class SourceEvidence(Base):
    """Field-level provenance: which source said what, where, and when."""

    __tablename__ = "source_evidence"
    id: Mapped[int] = mapped_column(primary_key=True)
    organization_id: Mapped[int | None] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    registration_id: Mapped[int | None] = mapped_column(ForeignKey("distributor_registrations.id", ondelete="CASCADE"), index=True)
    source_key: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    source_url: Mapped[str | None] = mapped_column(Text)
    field_name: Mapped[str] = mapped_column(Text, nullable=False)
    field_value: Mapped[str | None] = mapped_column(Text)
    excerpt: Mapped[str | None] = mapped_column(Text)
    captured_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    job_id: Mapped[int | None] = mapped_column(ForeignKey("discovery_jobs.id", ondelete="SET NULL"))
    merged_from_org_id: Mapped[int | None] = mapped_column(Integer)
    # Declared so a flush writes the firm / registration before evidence pointing at it, also when the ids
    # were assigned up front (imports take ids from the sequences instead of flushing each row).
    organization: Mapped["Organization | None"] = relationship(foreign_keys=[organization_id])
    registration: Mapped["DistributorRegistration | None"] = relationship(foreign_keys=[registration_id])


class VerificationHistory(Base):
    __tablename__ = "verification_history"
    id: Mapped[int] = mapped_column(primary_key=True)
    organization_id: Mapped[int | None] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    entity_type: Mapped[str] = mapped_column(Text, nullable=False)  # registration | contact | organization
    entity_id: Mapped[int | None] = mapped_column(Integer)
    kind: Mapped[str] = mapped_column(Text, nullable=False)  # arn | contact | identity | review
    status: Mapped[str] = mapped_column(Text, nullable=False)
    previous_status: Mapped[str | None] = mapped_column(Text)
    method: Mapped[str] = mapped_column(Text, nullable=False)
    evidence: Mapped[str | None] = mapped_column(Text)
    source_url: Mapped[str | None] = mapped_column(Text)
    verified_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    verified_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    organization: Mapped["Organization | None"] = relationship()  # flush order only (see SourceEvidence)


class DiscoveryJob(Base):
    __tablename__ = "discovery_jobs"
    __table_args__ = (CheckConstraint("completed_units >= 0 AND total_units >= 0", name="ck_job_units"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    job_type: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    status: Mapped[str] = mapped_column(Text, default=JobStatus.QUEUED, nullable=False, index=True)
    params: Mapped[dict] = mapped_column(JSONType, default=dict, nullable=False)
    total_units: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    completed_units: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    records_found: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    records_created: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    records_updated: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    duplicates_found: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    errors_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    api_calls: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    estimated_cost_usd: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    checkpoint: Mapped[dict] = mapped_column(JSONType, default=dict, nullable=False)
    message: Mapped[str | None] = mapped_column(Text)
    created_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    heartbeat_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class JobEvent(Base):
    __tablename__ = "job_events"
    id: Mapped[int] = mapped_column(primary_key=True)
    job_id: Mapped[int] = mapped_column(ForeignKey("discovery_jobs.id", ondelete="CASCADE"), index=True, nullable=False)
    level: Mapped[str] = mapped_column(Text, default="info", nullable=False)
    source: Mapped[str | None] = mapped_column(Text)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class ApiUsage(Base):
    __tablename__ = "api_usage"
    id: Mapped[int] = mapped_column(primary_key=True)
    provider: Mapped[str] = mapped_column(Text, nullable=False)
    day: Mapped[date] = mapped_column(Date, nullable=False)
    requests: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    cost_usd: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)

    __table_args__ = (UniqueConstraint("provider", "day", name="uq_usage_provider_day"),)


class LeadScore(Base):
    __tablename__ = "lead_scores"
    id: Mapped[int] = mapped_column(primary_key=True)
    organization_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True, nullable=False)
    total: Mapped[int] = mapped_column(Integer, nullable=False)
    products_score: Mapped[int] = mapped_column(Integer, nullable=False)
    identity_score: Mapped[int] = mapped_column(Integer, nullable=False)
    contact_score: Mapped[int] = mapped_column(Integer, nullable=False)
    activity_score: Mapped[int] = mapped_column(Integer, nullable=False)
    fit_score: Mapped[int] = mapped_column(Integer, nullable=False)
    rationale: Mapped[list] = mapped_column(JSONType, default=list, nullable=False)
    is_current: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    override_score: Mapped[int | None] = mapped_column(Integer)
    override_reason: Mapped[str | None] = mapped_column(Text)
    overridden_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    overridden_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    computed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    __table_args__ = (
        CheckConstraint("total BETWEEN 0 AND 100", name="ck_score_total"),
        CheckConstraint("override_score IS NULL OR override_score BETWEEN 0 AND 100", name="ck_score_override"),
    )


class SalesActivity(Base):
    __tablename__ = "sales_activities"
    id: Mapped[int] = mapped_column(primary_key=True)
    organization_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True, nullable=False)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    activity_type: Mapped[str] = mapped_column(Text, nullable=False)
    from_status: Mapped[str | None] = mapped_column(Text)
    to_status: Mapped[str | None] = mapped_column(Text)
    note: Mapped[str | None] = mapped_column(Text)
    follow_up_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class RMAssignment(Base):
    __tablename__ = "rm_assignments"
    id: Mapped[int] = mapped_column(primary_key=True)
    organization_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True, nullable=False)
    rm_user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True, nullable=False)
    assigned_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    assigned_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    unassigned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)


class ExportJob(Base):
    __tablename__ = "export_jobs"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    export_type: Mapped[str] = mapped_column(Text, nullable=False)
    file_format: Mapped[str] = mapped_column(Text, nullable=False)
    filters: Mapped[dict] = mapped_column(JSONType, default=dict, nullable=False)
    row_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    file_path: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, default="completed", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class StoredFile(Base):
    """A file the engine keeps — communication attachments, archived AMFI uploads, exports and reports —
    held in the database itself (services/filestore.py), so no data lives on disk. `key` is what other rows
    store (CommStep.attachment_path, ExportJob.file_path), e.g. "exports/prospects_all_20261207_101500.xlsx"."""
    __tablename__ = "stored_files"
    id: Mapped[int] = mapped_column(primary_key=True)
    key: Mapped[str] = mapped_column(Text, unique=True, nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    content_type: Mapped[str] = mapped_column(Text, nullable=False)
    size: Mapped[int] = mapped_column(Integer, nullable=False)
    content: Mapped[bytes] = mapped_column(LargeBinary, nullable=False, deferred=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class SuppressionRecord(Base):
    __tablename__ = "suppression_records"
    id: Mapped[int] = mapped_column(primary_key=True)
    kind: Mapped[str] = mapped_column(Text, nullable=False)  # email | phone | domain | organization | arn
    value: Mapped[str] = mapped_column(Text, nullable=False)
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    source: Mapped[str | None] = mapped_column(Text)
    created_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    __table_args__ = (
        UniqueConstraint("kind", "value", name="uq_suppression_kind_value"),
        CheckConstraint("kind IN ('email','phone','domain','organization','arn')", name="ck_suppression_kind"),
    )


class DuplicateCandidate(Base):
    __tablename__ = "duplicate_candidates"
    id: Mapped[int] = mapped_column(primary_key=True)
    org_a_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True, nullable=False)
    org_b_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True, nullable=False)
    score: Mapped[float] = mapped_column(Float, nullable=False)
    reasons: Mapped[list] = mapped_column(JSONType, default=list, nullable=False)
    status: Mapped[str] = mapped_column(Text, default="pending", nullable=False, index=True)
    resolved_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    __table_args__ = (
        UniqueConstraint("org_a_id", "org_b_id", name="uq_duplicate_pair"),
        CheckConstraint("org_a_id < org_b_id", name="ck_duplicate_ordered_pair"),
    )


class AuditLog(Base):
    __tablename__ = "audit_logs"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), index=True)
    action: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    entity_type: Mapped[str | None] = mapped_column(Text)
    entity_id: Mapped[str | None] = mapped_column(Text)
    details: Mapped[dict] = mapped_column(JSONType, default=dict, nullable=False)
    ip_address: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False, index=True)


class AppSetting(Base):
    __tablename__ = "app_settings"
    key: Mapped[str] = mapped_column(Text, primary_key=True)
    value: Mapped[dict] = mapped_column(JSONType, nullable=False)
    updated_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class CommTrack(TimestampMixin, Base):
    """A communication programme (e.g. new-distributor introduction, onboarding, monthly factsheet).

    sequence tracks send their steps once, `delay_days` after enrolment; recurring tracks resend
    their steps on a daily/weekly/monthly schedule for as long as the distributor stays enrolled."""
    __tablename__ = "comm_tracks"
    id: Mapped[int] = mapped_column(primary_key=True)
    key: Mapped[str] = mapped_column(Text, unique=True, nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(Text, default="sequence", nullable=False)  # sequence | recurring
    recurrence: Mapped[str | None] = mapped_column(Text)  # daily | weekly | monthly
    recurrence_day: Mapped[int | None] = mapped_column(Integer)  # weekday 0-6 (Mon=0) or day of month 1-28
    send_hour: Mapped[int] = mapped_column(Integer, default=10, nullable=False)  # IST hour for scheduled sends
    send_on_enroll: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    steps: Mapped[list["CommStep"]] = relationship(back_populates="track", cascade="all, delete-orphan",
                                                   order_by="[CommStep.delay_days, CommStep.position]")

    __table_args__ = (
        CheckConstraint("kind IN ('sequence','recurring')", name="ck_track_kind"),
        CheckConstraint("recurrence IS NULL OR recurrence IN ('daily','weekly','monthly')", name="ck_track_recurrence"),
    )


class CommStep(TimestampMixin, Base):
    __tablename__ = "comm_steps"
    id: Mapped[int] = mapped_column(primary_key=True)
    track_id: Mapped[int] = mapped_column(ForeignKey("comm_tracks.id", ondelete="CASCADE"), index=True, nullable=False)
    position: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    channel: Mapped[str] = mapped_column(Text, nullable=False)  # email | whatsapp
    delay_days: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    subject: Mapped[str | None] = mapped_column(Text)
    body: Mapped[str] = mapped_column(Text, default="", nullable=False)
    # WhatsApp Cloud API: business-initiated messages must use a Meta-approved template.
    wa_template_name: Mapped[str | None] = mapped_column(Text)
    wa_language: Mapped[str] = mapped_column(Text, default="en", nullable=False)
    wa_params: Mapped[list] = mapped_column(JSONType, default=list, nullable=False)  # placeholder per template variable
    attachment_path: Mapped[str | None] = mapped_column(Text)
    attachment_name: Mapped[str | None] = mapped_column(Text)
    wa_media_id: Mapped[str | None] = mapped_column(Text)
    wa_media_uploaded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)

    track: Mapped[CommTrack] = relationship(back_populates="steps")

    __table_args__ = (CheckConstraint("channel IN ('email','whatsapp')", name="ck_step_channel"),
                      CheckConstraint("delay_days >= 0", name="ck_step_delay"))


class CommEnrollment(TimestampMixin, Base):
    __tablename__ = "comm_enrollments"
    id: Mapped[int] = mapped_column(primary_key=True)
    organization_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True, nullable=False)
    track_id: Mapped[int] = mapped_column(ForeignKey("comm_tracks.id", ondelete="CASCADE"), index=True, nullable=False)
    status: Mapped[str] = mapped_column(Text, default="active", nullable=False, index=True)  # active | completed | stopped
    # How many steps it has passed (shown as "step X of Y"; not used to pick the next step).
    step_index: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    # Where it is in the track, by step identity: {"key": [delay_days, position, id] of the last step passed,
    # "done": ids of every step at or before it}; None = at the start. See communications.next_step.
    step_cursor: Mapped[dict | None] = mapped_column(JSONType)
    next_due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    waiting_reason: Mapped[str | None] = mapped_column(Text)
    stopped_reason: Mapped[str | None] = mapped_column(Text)
    enrolled_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    enrolled_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    last_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    organization: Mapped[Organization] = relationship()
    track: Mapped[CommTrack] = relationship()

    __table_args__ = (CheckConstraint("status IN ('active','completed','stopped')", name="ck_enrollment_status"),)


class CommMessage(Base):
    __tablename__ = "comm_messages"
    id: Mapped[int] = mapped_column(primary_key=True)
    enrollment_id: Mapped[int | None] = mapped_column(ForeignKey("comm_enrollments.id", ondelete="SET NULL"), index=True)
    organization_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True, nullable=False)
    track_id: Mapped[int | None] = mapped_column(ForeignKey("comm_tracks.id", ondelete="SET NULL"), index=True)
    step_id: Mapped[int | None] = mapped_column(ForeignKey("comm_steps.id", ondelete="SET NULL"))
    channel: Mapped[str] = mapped_column(Text, nullable=False)
    recipient: Mapped[str | None] = mapped_column(Text)
    subject: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, nullable=False, index=True)  # sent | failed | skipped | sending (in flight)
    detail: Mapped[str | None] = mapped_column(Text)
    provider_message_id: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False, index=True)


# ---- Row times as before the move to PostgreSQL ----
# Imports now save rows in batches (one flush per few hundred rows), so a column default would give every
# row of a batch the same time. Before, each row was saved as it was made and got its own time. Stamp
# the time columns when the object is made instead, so each row again has the moment it was created.
from sqlalchemy import event as _event  # noqa: E402

_STAMPED = ("created_at", "updated_at", "captured_at", "verified_at", "computed_at")


@_event.listens_for(Base, "init", propagate=True)
def _stamp_row_times(target, _args, kwargs) -> None:
    cols = target.__table__.columns
    now = None
    for name in _STAMPED:
        col = cols.get(name)
        if col is not None and col.default is not None and name not in kwargs:
            now = now or utcnow()
            kwargs[name] = now
