import {
  pgTable,
  pgEnum,
  uuid,
  text,
  date,
  integer,
  doublePrecision,
  boolean,
  jsonb,
  timestamp,
  unique,
  bigint,
  index,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import {
  USER_ROLES,
  CHANNELS,
  JOB_STATUSES,
  CHANNEL_STATUSES,
  EVENT_TYPES,
  WHATSAPP_BATCH_STATUSES,
} from "@crm/shared";

export const userRoleEnum = pgEnum("user_role", USER_ROLES);
export const channelEnum = pgEnum("channel", CHANNELS);
export const jobStatusEnum = pgEnum("job_status", JOB_STATUSES);
export const channelStatusEnum = pgEnum("channel_status", CHANNEL_STATUSES);
export const eventTypeEnum = pgEnum("event_type", EVENT_TYPES);
export const whatsappBatchStatusEnum = pgEnum("whatsapp_batch_status", WHATSAPP_BATCH_STATUSES);

export const users = pgTable("users", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  email: text("email").notNull().unique(),
  // Legacy — sign-in is email + one-time code (email and WhatsApp) now, never a password.
  passwordHash: text("password_hash"),
  name: text("name").notNull(),
  role: userRoleEnum("role").notNull().default("VIEWER"),
  // PENDING until the admin (ADMIN_EMAIL) approves a self-requested account; only APPROVED users
  // can sign in. Existing accounts default to APPROVED.
  status: text("status").notNull().default("APPROVED"),
  // International format, e.g. +919876543210. One number per person (unique index below).
  whatsappPhone: text("whatsapp_phone"),
  // When the person proved they own whatsappPhone with a WhatsApp code. Login codes go to WhatsApp
  // only once this is set — a number typed in by the admin isn't trusted until then.
  phoneVerifiedAt: timestamp("phone_verified_at", { withTimezone: true }),
  // Home-page sections this user may open (SECTION_KEYS in @crm/shared) — set by the admin when
  // approving access. The admin (ADMIN_EMAIL) always has every section regardless of this list.
  sections: jsonb("sections").$type<string[]>().notNull().default(["COMMUNICATION"]),
  approvedBy: uuid("approved_by"),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// One-time 6-digit codes: LOGIN (sent to email + WhatsApp) and PHONE_VERIFY (sent to the WhatsApp
// number being added — at access request, or when changing it on the profile). Only a hash of the
// code is stored; each code expires, allows a few wrong guesses, and can be used once.
export const authCodes = pgTable("auth_codes", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  email: text("email").notNull(),
  purpose: text("purpose").notNull(),
  // PHONE_VERIFY only: the number the code was sent to, so it can't be swapped after verifying.
  phone: text("phone"),
  codeHash: text("code_hash").notNull(),
  attempts: integer("attempts").notNull().default(0),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Backs real session revocation — the JWT alone can't be invalidated early (it's just a signed
// blob nobody can take back), so login creates a row here and every authenticated request checks
// it too. Logout (or a future "log this user out everywhere") marks it revoked, taking effect
// immediately instead of the token silently staying valid for its full lifetime regardless.
export const sessions = pgTable("sessions", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

export const clients = pgTable("clients", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  clientCode: text("client_code").notNull().unique(),
  firstName: text("first_name").notNull(),
  lastName: text("last_name"),
  email: text("email").unique(),
  phone: text("phone"),
  // From the subscription file's PAN column. Not unique: the same person can appear under more
  // than one email (286 PANs in the 05-11-2026 file) — the subscriber export dedupes on it.
  pan: text("pan"),
  // Date of birth, from the subscription file's DOB column (Communication > Update clients). Blank
  // until a file carrying it is uploaded; a blank DOB in a later file never clears one on file.
  // Used by the birthday export.
  dob: date("dob"),
  state: text("state"),
  riskProfile: text("risk_profile"),
  startDate: date("start_date"),
  status: text("status").notNull().default("ACTIVE"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const testRecipients = pgTable("test_recipients", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  phone: text("phone").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Clients who asked not to be contacted (Communication > Suppression List). Matched against the
// client file by email or mobile (last 10 digits); applied to every subscriber export (EMAIL blanks
// their email, WHATSAPP blanks their mobile, BOTH leaves them out entirely) and to every send:
// basket email campaigns, WhatsApp sends, test sends and the basket lists kept in Zoho.
export const suppressionList = pgTable(
  "suppression_list",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    name: text("name"),
    // Lower-case.
    email: text("email"),
    // The last 10 digits of the mobile number.
    phone: text("phone"),
    optOut: text("opt_out").notNull(),
    note: text("note"),
    addedBy: text("added_by"),
    // Keeping Zoho's basket lists in step with this entry (suppressionZoho.ts): PENDING / DONE /
    // FAILED, with a short note of what was done or what went wrong.
    zohoStatus: text("zoho_status"),
    zohoNote: text("zoho_note"),
    zohoSyncedAt: timestamp("zoho_synced_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    emailUnique: unique("suppression_list_email_unique").on(table.email),
    phoneUnique: unique("suppression_list_phone_unique").on(table.phone),
  }),
);

export const clientPortfolios = pgTable(
  "client_portfolios",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
    portfolioCode: text("portfolio_code").notNull(),
    portfolioName: text("portfolio_name").notNull(),
    subscriptionStatus: text("subscription_status").notNull().default("ACTIVE"),
    planType: text("plan_type"),
    cycle: text("cycle"),
    sourceListKey: text("source_list_key"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    clientPortfolioUnique: unique("client_portfolios_client_id_portfolio_code_key").on(table.clientId, table.portfolioCode),
  }),
);

export const templateFolders = pgTable(
  "template_folders",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    name: text("name").notNull(),
    // Mirrors the account's own separate Email/WhatsApp template libraries in Zoho.
    channel: channelEnum("channel").notNull(),
    // Set only by the Zoho template sync (services/templateSyncService.ts) — lets re-syncs
    // rename this folder instead of creating a duplicate. Null for manually-created folders.
    zohoFolderId: text("zoho_folder_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    nameChannelUnique: unique("template_folders_name_channel_key").on(table.name, table.channel),
  }),
);

export const communicationTemplates = pgTable("communication_templates", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  templateCode: text("template_code").notNull().unique(),
  channel: channelEnum("channel").notNull(),
  portfolioCode: text("portfolio_code"),
  // Which communication type this template is for (e.g. "Rebalance", "Day 2 Rebalance") — null
  // for the account's pre-existing templates, which predate this field and were all built for
  // the original Rebalance flow. Null is treated as "Rebalance-compatible" for matching/auto-
  // select purposes (see routes/templates.ts), but any OTHER type must match explicitly — a
  // basket with no template tagged for a given type shows no match rather than silently falling
  // back to an unrelated one (confirmed live: this was picking Green Energy's plain Rebalance
  // template for a Day 2 Rebalance job before this field existed).
  communicationType: text("communication_type"),
  folderId: uuid("folder_id").references(() => templateFolders.id, { onDelete: "set null" }),
  version: integer("version").notNull().default(1),
  subject: text("subject"),
  content: text("content").notNull(),
  variables: jsonb("variables").notNull().default(sql`'[]'::jsonb`),
  isActive: boolean("is_active").notNull().default(true),
  // Set only by the Zoho template sync (services/templateSyncService.ts) — stable match key so
  // re-syncs update this same row instead of creating a duplicate. templateCode itself never
  // changes once created (jobs reference it as a string), so it can't be used for re-matching.
  zohoTemplateId: text("zoho_template_id"),
  // WHATSAPP-channel templates only: the Zoho Journey that actually sends this
  // template (Open Trigger -> Send WhatsApp action). Zoho has no direct
  // WhatsApp-send API — triggering a published Journey via the public
  // Journey API is the confirmed-working mechanism. Null until that journey
  // is built in Zoho's UI for this template.
  whatsappJourneyKey: text("whatsapp_journey_key"),
  whatsappTriggerKey: text("whatsapp_trigger_key"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const communicationJobs = pgTable("communication_jobs", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  jobCode: text("job_code").notNull().unique(),
  communicationType: text("communication_type").notNull(),
  portfolioCode: text("portfolio_code").notNull(),
  communicationDate: date("communication_date").notNull(),
  sendDate: date("send_date").notNull(),
  sendTime: text("send_time").notNull(),
  timezone: text("timezone").notNull().default("Asia/Kolkata"),
  sendNow: boolean("send_now").notNull().default(false),
  channels: jsonb("channels").notNull(),
  emailTemplateCode: text("email_template_code"),
  whatsappTemplateCode: text("whatsapp_template_code"),
  // Per-send content that isn't fixed per basket and isn't per-recipient either — e.g. a
  // rebalance's "new additions" stock cards or that day's portfolio-report link, which change
  // every time this communication type is sent. Keys are referenced as {{key}} placeholders in
  // the template, merged into the same variables map as first_name/portfolio_name/etc. at
  // render time. Generic (not type-specific columns) so any future communication type can use it.
  extraContent: jsonb("extra_content").notNull().default({}),
  clientSelection: jsonb("client_selection").notNull(),
  status: jobStatusEnum("status").notNull().default("DRAFT"),
  renderedEmailSubject: text("rendered_email_subject"),
  renderedEmailHtml: text("rendered_email_html"),
  renderedWhatsappContent: text("rendered_whatsapp_content"),
  validationResult: jsonb("validation_result"),
  createdBy: uuid("created_by").references(() => users.id),
  approvedBy: uuid("approved_by").references(() => users.id),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const communicationRecipients = pgTable("communication_recipients", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  jobId: uuid("job_id").notNull().references(() => communicationJobs.id, { onDelete: "cascade" }),
  clientId: uuid("client_id").notNull().references(() => clients.id),
  snapshot: jsonb("snapshot").notNull(),
  emailStatus: channelStatusEnum("email_status").default("PENDING"),
  whatsappStatus: channelStatusEnum("whatsapp_status").default("PENDING"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const zohoCampaigns = pgTable(
  "zoho_campaigns",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    jobId: uuid("job_id").notNull().references(() => communicationJobs.id, { onDelete: "cascade" }),
    channel: channelEnum("channel").notNull(),
    zohoCampaignKey: text("zoho_campaign_key"),
    status: text("status"),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    rawResponse: jsonb("raw_response"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    jobChannelUnique: unique("zoho_campaigns_job_id_channel_key").on(table.jobId, table.channel),
  }),
);

export const communicationEvents = pgTable("communication_events", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  jobId: uuid("job_id").notNull().references(() => communicationJobs.id, { onDelete: "cascade" }),
  recipientId: uuid("recipient_id").references(() => communicationRecipients.id),
  channel: channelEnum("channel").notNull(),
  eventType: eventTypeEnum("event_type").notNull(),
  eventTime: timestamp("event_time", { withTimezone: true }).notNull().defaultNow(),
  rawPayload: jsonb("raw_payload"),
});

export const whatsappSendBatches = pgTable("whatsapp_send_batches", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  jobId: uuid("job_id").notNull().references(() => communicationJobs.id, { onDelete: "cascade" }),
  batchIndex: integer("batch_index").notNull(),
  // Denormalized at enqueue time so the worker needs no joins.
  journeyKey: text("journey_key").notNull(),
  triggerKey: text("trigger_key").notNull(),
  listKey: text("list_key").notNull(),
  leadEmails: jsonb("lead_emails").notNull(),
  status: whatsappBatchStatusEnum("status").notNull().default("PENDING"),
  triggeredLeads: jsonb("triggered_leads"),
  alreadyTriggered: jsonb("already_triggered"),
  ignoredLeads: jsonb("ignored_leads"),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  processedAt: timestamp("processed_at", { withTimezone: true }),
});

export const auditLogs = pgTable("audit_logs", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: uuid("user_id").references(() => users.id),
  action: text("action").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id"),
  details: jsonb("details"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// One row per AI call — Claude calls carry their real token counts and ₹ cost (priced from the
// model's per-token rate at USD_INR_RATE), so the month's spend is exact, not estimated. Gemini
// calls are logged too (cost 0) so it's visible which provider handled what.
export const aiUsage = pgTable("ai_usage", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  // Calendar month in India time, "YYYY-MM" — the budget period this call counts against.
  month: text("month").notNull(),
  feature: text("feature").notNull(),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  costInr: doublePrecision("cost_inr").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// The Claude budget for one calendar month (India time). Starts at AI_MONTHLY_CAP_INR (₹1,200) in
// CLAUDE mode; reaching the cap flips it to PAUSED (Gemini handles everything) until the admin
// either raises the cap for the rest of the month (back to CLAUDE) or picks GEMINI until month end.
// A new month gets a fresh row, so it always starts again at ₹1,200 on Claude.
export const aiBudgetMonths = pgTable("ai_budget_months", {
  month: text("month").primaryKey(),
  capInr: doublePrecision("cap_inr").notNull(),
  mode: text("mode").notNull().default("CLAUDE"),
  // Alert emails already sent for the CURRENT cap — cleared when the cap is raised.
  alertedNearAt: timestamp("alerted_near_at", { withTimezone: true }),
  alertedCapAt: timestamp("alerted_cap_at", { withTimezone: true }),
  updatedBy: uuid("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ── Expo section: event discovery, verification, scoring and pipeline ─────────────────────────
// Follows the Niveshaay Expo Intelligence blueprint (section 13). Every event fact keeps its
// source (expo_event_sources) and every material change is logged (expo_event_updates). Annual
// editions are separate events linked by series_id — never merged.

export const expoSeries = pgTable("expo_series", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  normalizedName: text("normalized_name").notNull(),
  organizer: text("organizer"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const expoEvents = pgTable("expo_events", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  seriesId: uuid("series_id").references(() => expoSeries.id),
  name: text("name").notNull(),
  normalizedName: text("normalized_name").notNull(),
  description: text("description"),
  categories: jsonb("categories").$type<string[]>().notNull().default([]),
  startDate: date("start_date"),
  endDate: date("end_date"),
  dateTextOriginal: text("date_text_original"),
  city: text("city"),
  state: text("state"),
  venue: text("venue"),
  organizer: text("organizer"),
  officialUrl: text("official_url"),
  canonicalUrl: text("canonical_url"),
  registrationUrl: text("registration_url"),
  exhibitorUrl: text("exhibitor_url"),
  sponsorshipUrl: text("sponsorship_url"),
  speakingUrl: text("speaking_url"),
  audienceSegments: jsonb("audience_segments").$type<string[]>().notNull().default([]),
  expectedAttendance: integer("expected_attendance"),
  ticketPrice: doublePrecision("ticket_price"),
  exhibitionPrice: doublePrecision("exhibition_price"),
  sponsorshipPrice: doublePrecision("sponsorship_price"),
  currency: text("currency"),
  registrationDeadline: date("registration_deadline"),
  // upcoming | ongoing | cancelled | postponed | completed | unknown
  eventStatus: text("event_status").notNull().default("unknown"),
  // UNVERIFIED | PARTIALLY_VERIFIED | VERIFIED | DATE_CONFIRMED | CANCELLED | POSTPONED
  verificationStatus: text("verification_status").notNull().default("UNVERIFIED"),
  confidence: jsonb("confidence").$type<Record<string, number>>().notNull().default({}),
  fieldEvidence: jsonb("field_evidence").$type<Record<string, string[]>>().notNull().default({}),
  missingFields: jsonb("missing_fields").$type<string[]>().notNull().default([]),
  conflicts: jsonb("conflicts").$type<string[]>().notNull().default([]),
  // { equity, aif, distribution: {score, breakdown, rationale}, overall, confidence, priority }
  scores: jsonb("scores").$type<Record<string, unknown>>(),
  overallScore: integer("overall_score"),
  priority: text("priority"),
  // { products[], participation[], verdict, nextAction, risks[], researchGaps[] }
  recommendation: jsonb("recommendation").$type<Record<string, unknown>>(),
  report: jsonb("report").$type<Record<string, unknown>>(),
  // DISCOVERED → ANALYZED → SHORTLISTED → ORGANIZER_CONTACTED → PROPOSAL_RECEIVED → APPROVED →
  // BOOKED → ATTENDED → FOLLOW_UP; side: REJECTED, NOT_RELEVANT, CANCELLED, POSTPONED, ARCHIVED
  pipelineStatus: text("pipeline_status").notNull().default("DISCOVERED"),
  ownerId: uuid("owner_id").references(() => users.id),
  nextAction: text("next_action"),
  nextActionDue: date("next_action_due"),
  rejectionReason: text("rejection_reason"),
  // Costs: quoted (from sources) vs entered/estimated, with assumptions — never mixed.
  costs: jsonb("costs").$type<Record<string, unknown>>().notNull().default({}),
  roiAssumptions: jsonb("roi_assumptions").$type<Record<string, unknown>>().notNull().default({}),
  outcome: jsonb("outcome").$type<Record<string, unknown>>(),
  possibleDuplicateOf: uuid("possible_duplicate_of"),
  firstDiscoveredAt: timestamp("first_discovered_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true }),
  lastScoredAt: timestamp("last_scored_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const expoEventSources = pgTable("expo_event_sources", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  eventId: uuid("event_id").notNull().references(() => expoEvents.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  canonicalUrl: text("canonical_url").notNull(),
  // official | registration | platform | association | news | search_result | manual | monitor
  sourceType: text("source_type").notNull(),
  sourceName: text("source_name"),
  evidenceSnippet: text("evidence_snippet"),
  officialFlag: boolean("official_flag").notNull().default(false),
  credibility: integer("credibility").notNull().default(50),
  contentHash: text("content_hash"),
  runId: uuid("run_id"),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
});

export const expoEventUpdates = pgTable("expo_event_updates", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  eventId: uuid("event_id").notNull().references(() => expoEvents.id, { onDelete: "cascade" }),
  field: text("field").notNull(),
  oldValue: text("old_value"),
  newValue: text("new_value"),
  // date_change | venue_change | organizer | registration | commercial | price | status | new_source | other
  changeType: text("change_type").notNull(),
  sourceUrl: text("source_url"),
  needsReview: boolean("needs_review").notNull().default(false),
  detectedAt: timestamp("detected_at", { withTimezone: true }).notNull().defaultNow(),
});

export const expoAiAnalyses = pgTable("expo_ai_analyses", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  eventId: uuid("event_id").references(() => expoEvents.id, { onDelete: "cascade" }),
  // extraction | scoring | report | suggestions
  kind: text("kind").notNull(),
  model: text("model").notNull(),
  promptVersion: text("prompt_version").notNull(),
  output: jsonb("output").$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const expoRuns = pgTable("expo_runs", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  // manual | core | rotation | long_horizon | monitor | reverify | deadline | rescore | url | suggest
  runType: text("run_type").notNull(),
  // RUNNING | DONE | PARTIAL | FAILED | BUDGET_PAUSED
  status: text("status").notNull().default("RUNNING"),
  triggeredBy: uuid("triggered_by"),
  queryCount: integer("query_count").notNull().default(0),
  resultsCount: integer("results_count").notNull().default(0),
  candidatesCount: integer("candidates_count").notNull().default(0),
  extractedCount: integer("extracted_count").notNull().default(0),
  newEventsCount: integer("new_events_count").notNull().default(0),
  updatedCount: integer("updated_count").notNull().default(0),
  duplicatesCount: integer("duplicates_count").notNull().default(0),
  errors: jsonb("errors").$type<string[]>().notNull().default([]),
  searchCostInr: doublePrecision("search_cost_inr").notNull().default(0),
  aiCostInr: doublePrecision("ai_cost_inr").notNull().default(0),
  log: jsonb("log").$type<string[]>().notNull().default([]),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
});

export const expoQueries = pgTable("expo_queries", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  runId: uuid("run_id").notNull().references(() => expoRuns.id, { onDelete: "cascade" }),
  queryText: text("query_text").notNull(),
  category: text("category"),
  city: text("city"),
  horizon: text("horizon"),
  provider: text("provider").notNull(),
  resultsCount: integer("results_count").notNull().default(0),
  newCandidates: integer("new_candidates").notNull().default(0),
  status: text("status").notNull(),
  error: text("error"),
  costInr: doublePrecision("cost_inr").notNull().default(0),
  executedAt: timestamp("executed_at", { withTimezone: true }).notNull().defaultNow(),
});

// Every page ever considered — so an unchanged page is never read (or paid for) twice.
export const expoPages = pgTable("expo_pages", {
  canonicalUrl: text("canonical_url").primaryKey(),
  url: text("url").notNull(),
  title: text("title"),
  // NEW | FILTERED | BLOCKED | NOT_EVENT | EXTRACTED | FAILED
  status: text("status").notNull().default("NEW"),
  reason: text("reason"),
  contentHash: text("content_hash"),
  eventId: uuid("event_id").references(() => expoEvents.id, { onDelete: "set null" }),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }),
  extractedAt: timestamp("extracted_at", { withTimezone: true }),
});

export const expoSources = pgTable("expo_sources", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  url: text("url").notNull().unique(),
  // organizer | association | exchange | platform | news | other
  sourceType: text("source_type").notNull(),
  // page | rss | sitemap
  method: text("method").notNull().default("page"),
  priority: integer("priority").notNull().default(2),
  cadenceDays: integer("cadence_days").notNull().default(2),
  // ACTIVE | PROPOSED | PAUSED | ERROR | REJECTED
  status: text("status").notNull().default("PROPOSED"),
  lastHash: text("last_hash"),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  lastError: text("last_error"),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const expoActions = pgTable("expo_actions", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  eventId: uuid("event_id").notNull().references(() => expoEvents.id, { onDelete: "cascade" }),
  actionType: text("action_type").notNull(),
  ownerId: uuid("owner_id").references(() => users.id),
  dueDate: date("due_date"),
  status: text("status").notNull().default("OPEN"),
  outcome: text("outcome"),
  createdBy: uuid("created_by").references(() => users.id),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const expoNotes = pgTable("expo_notes", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  eventId: uuid("event_id").notNull().references(() => expoEvents.id, { onDelete: "cascade" }),
  userId: uuid("user_id").references(() => users.id),
  note: text("note").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const expoNotifications = pgTable("expo_notifications", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  eventId: uuid("event_id").references(() => expoEvents.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  // Same event + same situation never alerts twice.
  dedupeKey: text("dedupe_key").notNull().unique(),
  readAt: timestamp("read_at", { withTimezone: true }),
  emailedAt: timestamp("emailed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Admin-editable configuration (weights, thresholds, queries, cities, budgets, schedule, alerts).
export const expoSettings = pgTable("expo_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedBy: uuid("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Small app-wide settings the admin changes from the dashboard (e.g. the default monthly AI limit).
export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedBy: uuid("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ── WhatsApp (SalesIQ) ─────────────────────────────────────────────────────────────────────────
// The WhatsApp chats of the business number connected in Zoho SalesIQ, copied here so the WhatsApp
// section (private to two people: apps/api/src/config/whatsappAccess.ts) can list, search and reply.
// SalesIQ stays the source of truth: these rows are refreshed from its API (apps/api/src/whatsapp/).

// DoubleTick: the chats of the second business number, in the same tables (channel = "doubletick").

// One row per chat. SalesIQ: id = SalesIQ's conversation id. DoubleTick: id = "dt-" + the customer's
// number in digits (DoubleTick keeps one chat per customer per business number).
export const waConversations = pgTable(
  "wa_conversations",
  {
    id: text("id").primaryKey(),
    // salesiq | doubletick — which business number (and service) the chat is on; replies go back the same way.
    channel: text("channel").notNull().default("salesiq"),
    visitorName: text("visitor_name"),
    // International format as SalesIQ gives it, e.g. +919876543210.
    phone: text("phone"),
    email: text("email"),
    // SalesIQ's chat state: state_key connected | end | waiting | …, status_key reopen | closed | missed | …
    stateKey: text("state_key"),
    statusKey: text("status_key"),
    statusLabel: text("status_label"),
    // The agent SalesIQ has on the chat (its routing), e.g. Pari.
    attenderName: text("attender_name"),
    attenderEmail: text("attender_email"),
    departmentName: text("department_name"),
    routingRule: text("routing_rule"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    // SalesIQ's own last_modified_time (ms): a change means the messages need refreshing.
    remoteModifiedMs: bigint("remote_modified_ms", { mode: "number" }),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
    lastMessageText: text("last_message_text"),
    // visitor | operator — who wrote the last real (text/file) message.
    lastMessageFrom: text("last_message_from"),
    // The customer's last message: WhatsApp allows free replies only within 24 hours of it.
    lastVisitorAt: timestamp("last_visitor_at", { withTimezone: true }),
    lastAgentAt: timestamp("last_agent_at", { withTimezone: true }),
    // Seconds from the customer's first message to the first agent reply (null until answered).
    firstResponseSec: integer("first_response_sec"),
    // Customer messages since the last agent reply.
    waitingCount: integer("waiting_count").notNull().default(0),
    // Who looks after the chat on the dashboard (Jay or Pari) — the dashboard's own assignment.
    assignedTo: uuid("assigned_to").references(() => users.id),
    assignedAt: timestamp("assigned_at", { withTimezone: true }),
    // Closed from the dashboard (DoubleTick chats): counts as closed until the customer writes again
    // (a message after closed_at reopens it, as in DoubleTick). Cleared by Reopen or a reply/template.
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedBy: uuid("closed_by").references(() => users.id),
    closedByName: text("closed_by_name"),
    // Time (ms) of the newest message stored: the next refresh asks SalesIQ only for later ones.
    messageCursorMs: bigint("message_cursor_ms", { mode: "number" }),
    messagesSyncedAt: timestamp("messages_synced_at", { withTimezone: true }),
    // The remote_modified_ms the messages were last fetched for: different = they need fetching.
    messagesForMs: bigint("messages_for_ms", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    lastMessageIdx: index("wa_conversations_last_message_idx").on(table.lastMessageAt),
    phoneIdx: index("wa_conversations_phone_idx").on(table.phone),
    channelIdx: index("wa_conversations_channel_idx").on(table.channel),
  }),
);

// One row per SalesIQ message (id = SalesIQ's message id, so the same message is never stored twice).
export const waMessages = pgTable(
  "wa_messages",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => waConversations.id),
    timeMs: bigint("time_ms", { mode: "number" }).notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
    // visitor | operator | system
    senderType: text("sender_type").notNull(),
    senderName: text("sender_name"),
    // text | file | info | other | auto (an automated template another system sent, e.g. login codes)
    kind: text("kind").notNull(),
    text: text("text"),
    // { name, type, size, attachmentId, width, height } for a file/image.
    file: jsonb("file").$type<Record<string, unknown>>(),
    // WhatsApp's own message id (SalesIQ third_party_msgid): present once WhatsApp has the message.
    waMessageId: text("wa_message_id"),
    isRead: boolean("is_read"),
    // DoubleTick only: sent | delivered | read | failed (SalesIQ doesn't report delivery).
    delivery: text("delivery"),
    // DoubleTick's error code when WhatsApp refused the message.
    errorCode: text("error_code"),
    // A reply sent from this dashboard: the person who typed it (all go out under one SalesIQ login).
    sentByUserId: uuid("sent_by_user_id").references(() => users.id),
    sentByName: text("sent_by_name"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    conversationTimeIdx: index("wa_messages_conversation_time_idx").on(table.conversationId, table.timeMs),
  }),
);

// Every reply sent from the dashboard, with who typed it — matched to its SalesIQ message afterwards.
export const waSends = pgTable("wa_sends", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  conversationId: text("conversation_id")
    .notNull()
    .references(() => waConversations.id),
  text: text("text").notNull(),
  // text | template (a WhatsApp-approved template: the only kind allowed outside the 24-hour window)
  kind: text("kind").notNull().default("text"),
  templateName: text("template_name"),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id),
  userName: text("user_name").notNull(),
  // SENT | FAILED
  status: text("status").notNull(),
  error: text("error"),
  messageId: text("message_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// SalesIQ webhook calls received (kept 30 days). body_hash makes a repeated delivery a no-op.
export const waEvents = pgTable("wa_events", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  bodyHash: text("body_hash").notNull().unique(),
  event: text("event"),
  conversationId: text("conversation_id"),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  processedAt: timestamp("processed_at", { withTimezone: true }),
  error: text("error"),
});

// Meet & Greet section: the client meet-and-greet events held — where and when, what each cost
// (one line per cost head), how many registered, how many actually came, and what came of it.
export const meetGreetEvents = pgTable("meet_greet_events", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  city: text("city").notNull(),
  venue: text("venue"),
  eventDate: date("event_date").notNull(),
  // PLANNED / COMPLETED / CANCELLED.
  status: text("status").notNull().default("COMPLETED"),
  registrations: integer("registrations"),
  attendees: integer("attendees"),
  // People who asked to be followed up, and clients who subscribed because of the event.
  leads: integer("leads"),
  conversions: integer("conversions"),
  // [{ label, amount }] in rupees: venue, food, promotion, travel and so on.
  costs: jsonb("costs").$type<{ label: string; amount: number }[]>().notNull().default([]),
  hosts: text("hosts"),
  notes: text("notes"),
  createdBy: text("created_by"),
  updatedBy: text("updated_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
