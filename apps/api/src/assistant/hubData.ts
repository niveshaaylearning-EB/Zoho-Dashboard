import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "@crm/db";
import { PORTFOLIOS } from "@crm/shared";
import { ToolInputError, type Catalog, type Source, type ToolDef } from "./types.js";

/**
 * The assistant's lookups for the two sections whose data lives in this app's own schema:
 * Communication and Expo. Fixed queries only; each runs in a READ ONLY transaction with a 15-second
 * limit, and none returns an e-mail address, phone number or PAN.
 */

type Row = Record<string, unknown>;

async function readOnly(query: SQL): Promise<Row[]> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET TRANSACTION READ ONLY`);
    await tx.execute(sql`SET LOCAL statement_timeout = 15000`);
    const res = await tx.execute(query);
    return (res as unknown as { rows: Row[] }).rows;
  });
}

function parse<T extends z.ZodTypeAny>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input ?? {});
  if (!r.success) throw new ToolInputError(r.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
  return r.data;
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD");
const dateSchema = { type: "string", description: "YYYY-MM-DD" };
const where = (conds: SQL[]) => (conds.length ? sql`WHERE ${sql.join(conds, sql` AND `)}` : sql``);
const num = (v: unknown) => (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v);
const tidy = (rows: Row[]) => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, num(v)])));

// ───────────────────────────── Communication ─────────────────────────────

const ACTIVE = ["SUBSCRIBED", "GRACE PERIOD", "SUBSCRIBED_USER_CANCELLED"];
const BASKETS = PORTFOLIOS.map((p) => `${p.code} (${p.name})`).join(", ");

const SUB_GROUPS = {
  basket: sql`cp.portfolio_name`,
  status: sql`cp.subscription_status`,
  added_month: sql`to_char(cp.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM')`,
} as const;
const JOB_GROUPS = {
  month: sql`to_char(j.send_date, 'YYYY-MM')`,
  type: sql`j.communication_type`,
  basket: sql`j.portfolio_code`,
  status: sql`j.status::text`,
} as const;

const subscriberInput = z
  .object({
    basket: z.string().max(60).optional(),
    statuses: z.array(z.string().max(40)).max(10).optional(),
    active_only: z.boolean().optional(),
    count: z.enum(["clients", "subscriptions"]).optional(),
    group_by: z.array(z.enum(["basket", "status", "added_month"])).max(2).optional(),
  })
  .strict();

const jobFilters = {
  send_from: date.optional(),
  send_to: date.optional(),
  type: z.string().max(60).optional(),
  basket: z.string().max(60).optional(),
  statuses: z.array(z.string().max(40)).max(10).optional(),
};
const jobStatsInput = z.object({ ...jobFilters, group_by: z.array(z.enum(["month", "type", "basket", "status"])).max(2).optional() }).strict();
const jobListInput = z.object({ ...jobFilters, limit: z.number().int().min(1).max(50).optional() }).strict();

const JOB_FILTER_SCHEMA = {
  send_from: { ...dateSchema, description: "Send date on or after (YYYY-MM-DD)." },
  send_to: { ...dateSchema, description: "Send date on or before (YYYY-MM-DD)." },
  type: { type: "string", description: 'Communication type, e.g. "Rebalance" or "Day 2 Rebalance".' },
  basket: { type: "string", description: `Basket code or name. Baskets: ${BASKETS}.` },
  statuses: {
    type: "array",
    items: { type: "string" },
    description: "Job statuses: DRAFT, VALIDATING, READY_FOR_APPROVAL, APPROVED, SCHEDULED, SENDING, SENT, PARTIALLY_FAILED, FAILED, CANCELLED.",
  },
};

const COMMUNICATION_TOOLS: ToolDef[] = [
  {
    name: "subscriber_stats",
    description:
      "Counts the Communication section's subscriber list (the clients that rebalance emails and WhatsApp messages go to), per basket and subscription status. " +
      "This list has no subscription start date, so it cannot say when someone became a client — use Business analysis for that. Optionally split by basket, status or the month the row was imported into the list.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        basket: { type: "string", description: `Basket code or name. Baskets: ${BASKETS}.` },
        statuses: { type: "array", items: { type: "string" }, description: "Subscription statuses: SUBSCRIBED, GRACE PERIOD, SUBSCRIBED_USER_CANCELLED, UNSUBSCRIBED, REQUESTED_ACCESS." },
        active_only: { type: "boolean", description: "Only active subscriptions (SUBSCRIBED, GRACE PERIOD, SUBSCRIBED_USER_CANCELLED)." },
        count: { type: "string", enum: ["clients", "subscriptions"], description: "clients = different people (default); subscriptions = one per client per basket." },
        group_by: { type: "array", items: { type: "string", enum: ["basket", "status", "added_month"] }, maxItems: 2 },
      },
      required: [],
    },
  },
  {
    name: "communication_stats",
    description:
      "Counts rebalance communications (send jobs) and their recipients, with delivery results (email and WhatsApp statuses) for the jobs that match. Optionally split by send month, type, basket or status.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: { ...JOB_FILTER_SCHEMA, group_by: { type: "array", items: { type: "string", enum: ["month", "type", "basket", "status"] }, maxItems: 2 } },
      required: [],
    },
  },
  {
    name: "list_communications",
    description: "Lists individual communications (newest send date first): job code, type, basket, send date and time, status, channels and number of recipients.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: { ...JOB_FILTER_SCHEMA, limit: { type: "integer", minimum: 1, maximum: 50, description: "Default 20." } },
      required: [],
    },
  },
];

const COMMUNICATION_BRIEF = `Communication section: rebalance and "Day 2 Rebalance" emails (sent through Zoho Campaigns) and WhatsApp messages to subscribers of Niveshaay's smallcase baskets.
- Subscriber list: one row per client (identified by e-mail) and one subscription per client per basket, imported from the smallcase subscriber export. Statuses: SUBSCRIBED, GRACE PERIOD and SUBSCRIBED_USER_CANCELLED count as active; UNSUBSCRIBED and REQUESTED_ACCESS (signed up, never paid) do not. The import date is not a subscription date; questions about new subscribers, renewals, revenue or exits belong to Business analysis.
- Communications: each send job is for one basket and one type, on a send date (India time), on email and/or WhatsApp. Statuses run DRAFT → VALIDATING → READY_FOR_APPROVAL → APPROVED → SCHEDULED → SENDING → SENT (or PARTIALLY_FAILED / FAILED / CANCELLED). Recipients are the clients picked for a job; each has an email status and a WhatsApp status (PENDING, SENT, DELIVERED, OPENED, CLICKED, READ, BOUNCED, FAILED, OPTED_OUT).
- Sends always skip the Suppression List.`;

function basketCond(column: SQL, basket: string): SQL {
  const b = basket.trim().toLowerCase();
  const known = PORTFOLIOS.find((p) => p.code.toLowerCase() === b || p.name.toLowerCase() === b);
  return known ? sql`${column} = ${known.code}` : sql`(${column} ILIKE ${"%" + b.replace(/[%_\\]/g, "") + "%"})`;
}

function jobConds(f: z.infer<typeof jobStatsInput> | z.infer<typeof jobListInput>): SQL[] {
  const c: SQL[] = [];
  if (f.send_from) c.push(sql`j.send_date >= ${f.send_from}::date`);
  if (f.send_to) c.push(sql`j.send_date <= ${f.send_to}::date`);
  if (f.type) c.push(sql`lower(j.communication_type) = ${f.type.trim().toLowerCase()}`);
  if (f.basket) c.push(basketCond(sql`j.portfolio_code`, f.basket));
  if (f.statuses?.length) c.push(sql`j.status::text IN (${sql.join(f.statuses.map((s) => sql`${s.trim().toUpperCase()}`), sql`, `)})`);
  return c;
}

async function runCommunication(tool: string, input: Record<string, unknown>): Promise<unknown> {
  if (tool === "subscriber_stats") {
    const f = parse(subscriberInput, input);
    const c: SQL[] = [];
    if (f.basket) {
      const b = f.basket.trim().toLowerCase();
      const known = PORTFOLIOS.find((p) => p.code.toLowerCase() === b || p.name.toLowerCase() === b);
      c.push(known ? sql`cp.portfolio_code = ${known.code}` : sql`(cp.portfolio_name ILIKE ${"%" + b.replace(/[%_\\]/g, "") + "%"})`);
    }
    if (f.statuses?.length) c.push(sql`cp.subscription_status IN (${sql.join(f.statuses.map((s) => sql`${s.trim().toUpperCase()}`), sql`, `)})`);
    if (f.active_only) c.push(sql`cp.subscription_status IN (${sql.join(ACTIVE.map((s) => sql`${s}`), sql`, `)})`);
    const metric = f.count === "subscriptions" ? sql`count(*)::int AS subscriptions` : sql`count(DISTINCT cp.client_id)::int AS clients`;
    const groups = (f.group_by ?? []).map((g) => ({ g, e: SUB_GROUPS[g] }));
    const select = groups.length ? sql.join([...groups.map(({ g, e }) => sql`${e} AS ${sql.raw(g)}`), metric], sql`, `) : metric;
    const groupSql = groups.length ? sql`GROUP BY ${sql.join(groups.map(({ e }) => e), sql`, `)} ORDER BY 1, 2 LIMIT 200` : sql``;
    const rows = await readOnly(sql`SELECT ${select} FROM client_portfolios cp ${where(c)} ${groupSql}`);
    return groups.length ? { rows: tidy(rows) } : tidy(rows)[0];
  }
  if (tool === "communication_stats") {
    const f = parse(jobStatsInput, input);
    const c = jobConds(f);
    const groups = (f.group_by ?? []).map((g) => ({ g, e: JOB_GROUPS[g] }));
    const metrics = sql`count(DISTINCT j.id)::int AS jobs, count(r.id)::int AS recipients`;
    const select = groups.length ? sql.join([...groups.map(({ g, e }) => sql`${e} AS ${sql.raw(g)}`), metrics], sql`, `) : metrics;
    const groupSql = groups.length ? sql`GROUP BY ${sql.join(groups.map(({ e }) => e), sql`, `)} ORDER BY 1, 2 LIMIT 200` : sql``;
    const [rows, email, whatsapp] = await Promise.all([
      readOnly(sql`SELECT ${select} FROM communication_jobs j LEFT JOIN communication_recipients r ON r.job_id = j.id ${where(c)} ${groupSql}`),
      readOnly(sql`SELECT coalesce(r.email_status::text, 'PENDING') AS status, count(*)::int AS n FROM communication_jobs j JOIN communication_recipients r ON r.job_id = j.id ${where(c)} GROUP BY 1 ORDER BY 2 DESC`),
      readOnly(sql`SELECT coalesce(r.whatsapp_status::text, 'PENDING') AS status, count(*)::int AS n FROM communication_jobs j JOIN communication_recipients r ON r.job_id = j.id ${where(c)} GROUP BY 1 ORDER BY 2 DESC`),
    ]);
    return {
      ...(groups.length ? { rows: tidy(rows) } : tidy(rows)[0]),
      recipient_email_status: Object.fromEntries(email.map((r) => [r.status, r.n])),
      recipient_whatsapp_status: Object.fromEntries(whatsapp.map((r) => [r.status, r.n])),
    };
  }
  if (tool === "list_communications") {
    const f = parse(jobListInput, input);
    const rows = await readOnly(sql`
      SELECT j.job_code, j.communication_type AS type, j.portfolio_code AS basket, to_char(j.send_date, 'YYYY-MM-DD') AS send_date,
             j.send_time, j.status::text AS status, j.channels, (SELECT count(*)::int FROM communication_recipients r WHERE r.job_id = j.id) AS recipients
      FROM communication_jobs j ${where(jobConds(f))}
      ORDER BY j.send_date DESC, j.created_at DESC LIMIT ${f.limit ?? 20}`);
    return { rows: tidy(rows) };
  }
  throw new ToolInputError(`Unknown lookup ${tool}`);
}

export const communicationSource: Source = {
  section: "COMMUNICATION",
  label: "Communication",
  prefix: "comm",
  async catalog(): Promise<Catalog> {
    return { brief: COMMUNICATION_BRIEF, tools: COMMUNICATION_TOOLS };
  },
  run: (_user, tool, input) => runCommunication(tool, input),
};

// ───────────────────────────── Expo ─────────────────────────────

const PIPELINE =
  "DISCOVERED, ANALYZED, SHORTLISTED, ORGANIZER_CONTACTED, PROPOSAL_RECEIVED, APPROVED, BOOKED, ATTENDED, FOLLOW_UP, REJECTED, NOT_RELEVANT, CANCELLED, POSTPONED, ARCHIVED";

const EVENT_GROUPS = {
  start_month: sql`to_char(e.start_date, 'YYYY-MM')`,
  discovered_month: sql`to_char(e.first_discovered_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM')`,
  city: sql`e.city`,
  state: sql`e.state`,
  pipeline_status: sql`e.pipeline_status`,
  priority: sql`e.priority`,
  verification_status: sql`e.verification_status`,
  category: sql`cat.value`,
} as const;
type EventGroup = keyof typeof EVENT_GROUPS;

const eventFilters = {
  start_from: date.optional(),
  start_to: date.optional(),
  discovered_from: date.optional(),
  discovered_to: date.optional(),
  city: z.string().max(60).optional(),
  state: z.string().max(60).optional(),
  pipeline_statuses: z.array(z.string().max(40)).max(14).optional(),
  priorities: z.array(z.string().max(20)).max(5).optional(),
  category: z.string().max(60).optional(),
  include_duplicates: z.boolean().optional(),
};
const eventStatsInput = z
  .object({ ...eventFilters, group_by: z.array(z.enum(Object.keys(EVENT_GROUPS) as [EventGroup, ...EventGroup[]])).max(2).optional() })
  .strict();
const eventListInput = z
  .object({ ...eventFilters, sort: z.enum(["start_date", "score"]).optional(), limit: z.number().int().min(1).max(50).optional() })
  .strict();

const EVENT_FILTER_SCHEMA = {
  start_from: { ...dateSchema, description: "Event starts on or after (YYYY-MM-DD)." },
  start_to: { ...dateSchema, description: "Event starts on or before (YYYY-MM-DD)." },
  discovered_from: { ...dateSchema, description: "First found by the dashboard on or after (YYYY-MM-DD)." },
  discovered_to: { ...dateSchema, description: "First found by the dashboard on or before (YYYY-MM-DD)." },
  city: { type: "string" },
  state: { type: "string" },
  pipeline_statuses: { type: "array", items: { type: "string" }, description: `Pipeline statuses: ${PIPELINE}.` },
  priorities: { type: "array", items: { type: "string" }, description: "HIGH, MODERATE, LOW." },
  category: { type: "string", description: "e.g. wealth_management, financial_distribution, fintech, investment, retail_investor, alternative_investments." },
  include_duplicates: { type: "boolean", description: "Also count events flagged as possible duplicates (default false)." },
};

const EXPO_TOOLS: ToolDef[] = [
  {
    name: "event_stats",
    description: "Counts finance / fintech / wealth / distributor events tracked in the Expo section, optionally split by start month, month found, city, state, pipeline status, priority, verification status or category.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: { ...EVENT_FILTER_SCHEMA, group_by: { type: "array", items: { type: "string", enum: Object.keys(EVENT_GROUPS) }, maxItems: 2 } },
      required: [],
    },
  },
  {
    name: "list_events",
    description: "Lists events with their dates, city, venue, organizer, pipeline status, priority, score (0–100), verification, expected attendance, prices and next action.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        ...EVENT_FILTER_SCHEMA,
        sort: { type: "string", enum: ["start_date", "score"], description: "start_date = soonest first (default); score = highest first." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Default 20." },
      },
      required: [],
    },
  },
];

const EXPO_BRIEF = `Expo section: finance, fintech, wealth and distributor events across India that the dashboard discovers, verifies, scores (overall score 0–100, priority HIGH / MODERATE / LOW) and tracks through a pipeline (${PIPELINE}).
- "Upcoming" = start date today or later. Dates are the event's own dates; "found/discovered" is when the dashboard first found it.
- Verification status says how far the details were confirmed (e.g. UNVERIFIED, PARTIALLY_VERIFIED, DATE_CONFIRMED). Prices are in the event's currency (usually INR).
- Events flagged as possible duplicates of another event are left out unless asked for.`;

function eventConds(f: z.infer<typeof eventStatsInput> | z.infer<typeof eventListInput>): SQL[] {
  const c: SQL[] = [];
  if (f.start_from) c.push(sql`e.start_date >= ${f.start_from}::date`);
  if (f.start_to) c.push(sql`e.start_date <= ${f.start_to}::date`);
  if (f.discovered_from) c.push(sql`(e.first_discovered_at AT TIME ZONE 'Asia/Kolkata')::date >= ${f.discovered_from}::date`);
  if (f.discovered_to) c.push(sql`(e.first_discovered_at AT TIME ZONE 'Asia/Kolkata')::date <= ${f.discovered_to}::date`);
  if (f.city) c.push(sql`lower(e.city) = ${f.city.trim().toLowerCase()}`);
  if (f.state) c.push(sql`lower(e.state) = ${f.state.trim().toLowerCase()}`);
  if (f.pipeline_statuses?.length) c.push(sql`e.pipeline_status IN (${sql.join(f.pipeline_statuses.map((s) => sql`${s.trim().toUpperCase()}`), sql`, `)})`);
  if (f.priorities?.length) c.push(sql`e.priority IN (${sql.join(f.priorities.map((s) => sql`${s.trim().toUpperCase()}`), sql`, `)})`);
  if (f.category) c.push(sql`e.categories ? ${f.category.trim().toLowerCase()}`);
  if (!f.include_duplicates) c.push(sql`e.possible_duplicate_of IS NULL`);
  return c;
}

async function runExpo(tool: string, input: Record<string, unknown>): Promise<unknown> {
  if (tool === "event_stats") {
    const f = parse(eventStatsInput, input);
    const groups = (f.group_by ?? []).map((g) => ({ g, e: EVENT_GROUPS[g] }));
    const byCategory = groups.some(({ g }) => g === "category");
    const from = byCategory ? sql`expo_events e CROSS JOIN LATERAL jsonb_array_elements_text(e.categories) AS cat(value)` : sql`expo_events e`;
    const metric = sql`count(DISTINCT e.id)::int AS events`;
    const select = groups.length ? sql.join([...groups.map(({ g, e }) => sql`${e} AS ${sql.raw(g)}`), metric], sql`, `) : metric;
    const groupSql = groups.length ? sql`GROUP BY ${sql.join(groups.map(({ e }) => e), sql`, `)} ORDER BY 1, 2 LIMIT 200` : sql``;
    const rows = await readOnly(sql`SELECT ${select} FROM ${from} ${where(eventConds(f))} ${groupSql}`);
    return groups.length ? { rows: tidy(rows) } : tidy(rows)[0];
  }
  if (tool === "list_events") {
    const f = parse(eventListInput, input);
    const order = f.sort === "score" ? sql`e.overall_score DESC NULLS LAST, e.start_date` : sql`e.start_date NULLS LAST, e.name`;
    const rows = await readOnly(sql`
      SELECT e.name, to_char(e.start_date, 'YYYY-MM-DD') AS start_date, to_char(e.end_date, 'YYYY-MM-DD') AS end_date, e.city, e.state, e.venue,
             e.organizer, e.pipeline_status, e.priority, e.overall_score AS score, e.verification_status, e.event_status,
             e.expected_attendance, e.ticket_price, e.exhibition_price, e.sponsorship_price, e.currency, e.official_url,
             e.next_action, to_char(e.next_action_due, 'YYYY-MM-DD') AS next_action_due, e.categories
      FROM expo_events e ${where(eventConds(f))} ORDER BY ${order} LIMIT ${f.limit ?? 20}`);
    return { rows: tidy(rows) };
  }
  throw new ToolInputError(`Unknown lookup ${tool}`);
}

export const expoSource: Source = {
  section: "EXPO",
  label: "Expo",
  prefix: "expo",
  async catalog(): Promise<Catalog> {
    return { brief: EXPO_BRIEF, tools: EXPO_TOOLS };
  },
  run: (_user, tool, input) => runExpo(tool, input),
};
