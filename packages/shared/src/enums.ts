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

// Areas of the app shown as cards on the home page. Each user is given access to some of them
// (users.sections); the admin (ADMIN_EMAIL) always has all of them. The server blocks every API
// route of a section the user doesn't have — hiding the card alone isn't the protection.
export const SECTIONS = [
  { key: "COMMUNICATION", label: "Communication", description: "Rebalance and Day 2 Rebalance emails and WhatsApp messages to subscribers." },
  { key: "EMAIL_TRACKER", label: "Email tracker", description: "Client emails to research.smallcase@: reply times, pending replies, query types and the weekly review." },
  { key: "DISTRIBUTOR", label: "Distributor", description: "MF/PMS/AIF distributor prospects: discovery, verification, scoring, pipeline and outreach." },
  { key: "CRM", label: "CRM", description: "Prospective AIF clients: leads, follow-up calls and meetings, the journey of each lead, and conversion analytics." },
  { key: "BUSINESS_ANALYSIS", label: "Business analysis", description: "Equity subscription business from the subscriber export: subscribers, revenue, retention, renewals, products, pricing, investors, distribution and geography." },
  { key: "EXPO", label: "Expo", description: "Finance, fintech, wealth and distributor events across India: discovered, verified, scored and tracked through to follow-up." },
  { key: "MEET_GREET", label: "Meet & Greet", description: "Our client meet-and-greet events: where and when each was held, what it cost, how many registered, how many actually came, and what came of it." },
] as const;
export type SectionKey = (typeof SECTIONS)[number]["key"];
export const SECTION_KEYS = SECTIONS.map((s) => s.key) as SectionKey[];
