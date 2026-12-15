"""Controlled vocabularies shared by the API, services and exports."""

from enum import StrEnum


class Role(StrEnum):
    ADMIN = "admin"
    COMPLIANCE = "compliance"
    MANAGER = "manager"
    RM = "rm"
    VIEWER = "viewer"


class DistributorCategory(StrEnum):
    MFD = "AMFI-registered Mutual Fund Distributor"
    IFA = "Independent Financial Advisor"
    WEALTH_MGMT = "Wealth Management Company"
    PMS_DISTRIBUTOR = "PMS Distributor"
    AIF_DISTRIBUTOR = "AIF Distributor"
    PRODUCT_DISTRIBUTION = "Financial Product Distribution Firm"
    INDEPENDENT_WEALTH_ADVISOR = "Independent Wealth Advisor"
    MULTI_PRODUCT = "Multi-product Investment Distribution Firm"
    UNCLASSIFIED = "Unclassified"


class Product(StrEnum):
    MUTUAL_FUNDS = "Mutual Funds"
    PMS = "PMS"
    AIF = "AIF"
    EQUITY_ADVISORY = "Equity Advisory"
    BROKING = "Broking"
    INSURANCE = "Insurance"
    MULTI_PRODUCT = "Multi-product Wealth Distribution"


class ArnStatus(StrEnum):
    VERIFIED_ACTIVE = "Verified Active"
    VERIFIED_EXPIRED = "Verified Expired"
    SUSPENDED = "Suspended / Terminated"
    NOT_FOUND = "Not Found"
    NOT_APPLICABLE = "Not Applicable"
    PENDING = "Pending Verification"


class ContactStatus(StrEnum):
    MANUALLY_CONFIRMED = "Manually Confirmed"
    DELIVERABILITY_CHECKED = "Deliverability Checked"
    PUBLICLY_LISTED = "Publicly Listed"
    FORMAT_VALIDATED = "Format Validated"
    UNVERIFIED = "Unverified"
    INVALID = "Invalid"


# Higher rank = stronger evidence. Used to pick a prospect's best contact status.
CONTACT_STATUS_RANK = {
    ContactStatus.INVALID: 0,
    ContactStatus.UNVERIFIED: 1,
    ContactStatus.FORMAT_VALIDATED: 2,
    ContactStatus.PUBLICLY_LISTED: 3,
    ContactStatus.DELIVERABILITY_CHECKED: 4,
    ContactStatus.MANUALLY_CONFIRMED: 5,
}


class IdentityStatus(StrEnum):
    VERIFIED = "Verified"
    PARTIALLY_VERIFIED = "Partially Verified"
    UNVERIFIED = "Unverified"


class ReviewStatus(StrEnum):
    PENDING = "Pending Review"
    APPROVED = "Approved"
    REJECTED = "Rejected"
    FLAGGED = "Flagged"


class PipelineStatus(StrEnum):
    NEW = "New Prospect"
    VERIFICATION_PENDING = "Verification Pending"
    READY = "Ready for Outreach"
    CONTACTED = "Contacted"
    FOLLOW_UP = "Follow-up Required"
    INTERESTED = "Interested"
    MEETING = "Meeting Scheduled"
    PROPOSAL = "Proposal Shared"
    UNDER_REVIEW = "Partnership Under Review"
    CONVERTED = "Converted"
    NOT_INTERESTED = "Not Interested"
    DO_NOT_CONTACT = "Do Not Contact"


# Statuses that represent an actual outreach touch; blocked for suppressed prospects.
OUTREACH_STATUSES = {
    PipelineStatus.CONTACTED,
    PipelineStatus.FOLLOW_UP,
    PipelineStatus.INTERESTED,
    PipelineStatus.MEETING,
    PipelineStatus.PROPOSAL,
    PipelineStatus.UNDER_REVIEW,
    PipelineStatus.CONVERTED,
}


class Priority(StrEnum):
    HIGH = "High Priority"
    MEDIUM = "Medium Priority"
    LOW = "Low Priority"


class JobType(StrEnum):
    DISCOVERY = "discovery"
    ENRICH_WEBSITES = "enrich_websites"
    FIND_WEBSITES = "find_websites"
    VERIFY_ARN = "verify_arn"
    VERIFY_CONTACTS = "verify_contacts"
    CLASSIFY = "classify"
    SCORE = "score"
    DETECT_DUPLICATES = "detect_duplicates"
    PURGE_EXPIRED_PLACES = "purge_expired_places"
    RETENTION = "retention"
    LINKEDIN_PEOPLE = "linkedin_people"


class JobStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    PAUSE_REQUESTED = "pause_requested"
    PAUSED = "paused"
    STOP_REQUESTED = "stop_requested"
    STOPPED = "stopped"
    COMPLETED = "completed"
    FAILED = "failed"


ACTIVE_JOB_STATUSES = {JobStatus.QUEUED, JobStatus.RUNNING, JobStatus.PAUSE_REQUESTED, JobStatus.STOP_REQUESTED}


class SourceKey(StrEnum):
    AMFI_IMPORT = "amfi_directory_import"
    ARN_FEED = "licensed_arn_feed"
    GOOGLE_PLACES = "google_places"
    SEARCH_API = "search_api"
    WEBSITE = "company_website"
    LINKEDIN_IMPORT = "linkedin_manual_import"
    LINKEDIN_APIFY = "linkedin_apify"
    MANUAL = "manual_entry"
    CSV_IMPORT = "csv_import"
    AMC_DISCLOSURE = "amc_disclosure_list"
