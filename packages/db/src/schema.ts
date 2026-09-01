import {
  pgTable,
  pgEnum,
  uuid,
  text,
  date,
  integer,
  boolean,
  jsonb,
  timestamp,
  unique,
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
  passwordHash: text("password_hash").notNull(),
  name: text("name").notNull(),
  role: userRoleEnum("role").notNull().default("VIEWER"),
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
