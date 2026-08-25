export const USER_ROLES = ["ADMIN", "CREATOR", "APPROVER", "VIEWER"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const CHANNELS = ["EMAIL", "WHATSAPP"] as const;
export type Channel = (typeof CHANNELS)[number];

// Baskets with active rebalance communication templates.
export const PORTFOLIOS = [
  { code: "GREEN_ENERGY", name: "Green Energy" },
  { code: "TECHSTACK_THEME", name: "TechStack" },
  { code: "TRENDS_TRILOGY", name: "Trilogy" },
  { code: "IPO_PORTFOLIO", name: "IPO Basket" },
  { code: "CONSUMER_PORTFOLIO", name: "Consumer Trends" },
  { code: "MAKE_IN_INDIA", name: "Make in India" },
  { code: "MID_SMALL_CAP", name: "Mid & Small Cap" },
] as const;
export type PortfolioCode = (typeof PORTFOLIOS)[number]["code"];

export function portfolioCodeToName(code: string): string {
  const known = PORTFOLIOS.find((p) => p.code === code);
  if (known) return known.name;
  return code
    .toLowerCase()
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

// Section 8 of the spec, in order.
export const JOB_STATUSES = [
  "DRAFT",
  "VALIDATING",
  "READY_FOR_APPROVAL",
  "APPROVED",
  "SCHEDULED",
  "SENDING",
  "SENT",
  "PARTIALLY_FAILED",
  "FAILED",
  "CANCELLED",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

// Allowed forward transitions. Anything not listed here is rejected by the
// job status machine, including any attempt to move a job backwards.
export const JOB_STATUS_TRANSITIONS: Record<JobStatus, JobStatus[]> = {
  DRAFT: ["VALIDATING"],
  VALIDATING: ["READY_FOR_APPROVAL", "DRAFT"],
  READY_FOR_APPROVAL: ["APPROVED", "DRAFT", "CANCELLED"],
  APPROVED: ["SCHEDULED", "CANCELLED"],
  SCHEDULED: ["SENDING", "CANCELLED"],
  SENDING: ["SENT", "PARTIALLY_FAILED", "FAILED"],
  SENT: [],
  PARTIALLY_FAILED: [],
  FAILED: ["DRAFT"],
  CANCELLED: [],
};

export const RECIPIENT_SELECTION_MODES = [
  "ALL_ELIGIBLE",
  "SEGMENT",
  "FILTER",
  "MANUAL",
  "TEST_LIST",
] as const;
export type RecipientSelectionMode = (typeof RECIPIENT_SELECTION_MODES)[number];

export const CHANNEL_STATUSES = [
  "PENDING",
  "SENT",
  "DELIVERED",
  "OPENED",
  "CLICKED",
  "READ",
  "BOUNCED",
  "FAILED",
  "OPTED_OUT",
] as const;
export type ChannelStatus = (typeof CHANNEL_STATUSES)[number];

export const EVENT_TYPES = [
  "SENT",
  "DELIVERED",
  "OPENED",
  "CLICKED",
  "BOUNCED",
  "READ",
  "FAILED",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const WHATSAPP_BATCH_STATUSES = ["PENDING", "PROCESSING", "DONE", "FAILED"] as const;
export type WhatsAppBatchStatus = (typeof WHATSAPP_BATCH_STATUSES)[number];

// Section 11: permissions for create, edit, approve, schedule and send.
// "view" covers real client PII (recipient lists, subscriber export) — every operator role has
// it, but VIEWER (by design, zero permissions) does not, so a report-only account can never pull
// client names/emails/phones just by being logged in.
export type Permission = "create" | "edit" | "approve" | "schedule" | "send" | "cancel" | "view";

export const ROLE_PERMISSIONS: Record<UserRole, Permission[]> = {
  ADMIN: ["create", "edit", "approve", "schedule", "send", "cancel", "view"],
  CREATOR: ["create", "edit", "view"],
  APPROVER: ["approve", "schedule", "send", "cancel", "view"],
  VIEWER: [],
};

export function roleHasPermission(role: UserRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}
