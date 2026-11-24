from datetime import date, datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, EmailStr, Field


class ORM(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: "UserOut"


class UserOut(ORM):
    id: int
    email: str
    full_name: str
    role: str
    is_active: bool
    last_login_at: datetime | None = None
    whatsapp_phone: str | None = None
    whatsapp_verified_at: datetime | None = None


class UserCreate(BaseModel):
    email: EmailStr
    full_name: str
    role: str


class UserUpdate(BaseModel):
    full_name: str | None = None
    role: str | None = None
    is_active: bool | None = None


class CityIn(BaseModel):
    name: str
    state: str
    target_leads: int = Field(ge=0)
    aliases: list[str] = []
    is_active: bool = True
    sort_order: int = 0


class CityOut(ORM, CityIn):
    id: int


class ProspectRow(BaseModel):
    """Flattened row for the prospect table (spec section 8, 25 columns)."""

    id: int
    prospect_code: str | None
    name: str
    arn: str | None
    arn_status: str
    category: str | None
    categories: list[str]
    products: list[str]
    contact_person: str | None
    designation: str | None
    business_mobile: str | None
    business_email: str | None
    website: str | None
    city: str | None
    state: str | None
    address: str | None
    source_name: str | None
    source_url: str | None
    last_verified_at: datetime | None
    contact_status: str
    identity_status: str
    lead_score: int | None
    lead_priority: str | None
    assigned_rm_id: int | None
    assigned_rm: str | None
    pipeline_status: str
    last_contacted_at: datetime | None
    next_follow_up_at: datetime | None
    remarks: str | None
    review_status: str
    do_not_contact: bool


class ProspectPage(BaseModel):
    items: list[ProspectRow]
    total: int
    page: int
    page_size: int


class ProspectCreate(BaseModel):
    name: str
    website: str | None = None
    phone: str | None = None
    email: str | None = None
    address: str | None = None
    city: str | None = None
    state: str | None = None
    arn: str | None = None
    contact_person: str | None = None
    designation: str | None = None
    source_url: str = Field(description="Where this information was found (required for provenance)")
    remarks: str | None = None


class ProspectUpdate(BaseModel):
    name: str | None = None
    website: str | None = None
    category: str | None = None
    categories: list[str] | None = None
    remarks: str | None = None
    assigned_rm_id: int | None = None
    pipeline_status: str | None = None
    next_follow_up_at: datetime | None = None
    outreach_basis: str | None = None
    do_not_contact: bool | None = None
    products: list[str] | None = None


class BulkUpdate(BaseModel):
    ids: list[int]
    changes: ProspectUpdate


class ScoreOverride(BaseModel):
    score: int | None = Field(default=None, ge=0, le=100)
    reason: str = ""


class ContactIn(BaseModel):
    contact_type: str = Field(pattern="^(phone|email|person)$")
    value: str
    person_name: str | None = None
    designation: str | None = None
    source_url: str | None = None
    is_public: bool = True


class ContactVerifyIn(BaseModel):
    status: str
    evidence: str


class ReviewIn(BaseModel):
    action: str = Field(pattern="^(approve|reject|flag|reopen)$")
    notes: str | None = None
    corrections: ProspectUpdate | None = None


class ArnVerifyIn(BaseModel):
    arn: str | None = None
    status: str
    evidence: str = Field(min_length=5)
    source_url: str | None = None
    registered_name: str | None = None
    valid_till: date | None = None


class ActivityIn(BaseModel):
    activity_type: str = Field(pattern="^(note|call|email|meeting|status_change|follow_up)$")
    note: str | None = None
    to_status: str | None = None
    follow_up_at: datetime | None = None


class JobCreate(BaseModel):
    job_type: str
    params: dict[str, Any] = {}


class JobOut(ORM):
    id: int
    job_type: str
    status: str
    params: dict
    total_units: int
    completed_units: int
    records_found: int
    records_created: int
    records_updated: int
    duplicates_found: int
    errors_count: int
    api_calls: int
    estimated_cost_usd: float
    checkpoint: dict
    message: str | None
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None
    heartbeat_at: datetime | None


class SuppressionIn(BaseModel):
    kind: str = Field(pattern="^(email|phone|domain|organization|arn)$")
    value: str
    reason: str = Field(min_length=3)
    source: str | None = None


class ExportIn(BaseModel):
    export_type: str = "all"
    file_format: str = Field(default="xlsx", pattern="^(xlsx|csv)$")
    city_id: int | None = None  # 0 = Rest of India
    state: str | None = None
    category: str | None = None
    rm_id: int | None = None
    include_suppressed: bool = False


TokenOut.model_rebuild()
