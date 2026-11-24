import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { and, asc, desc, eq, gte, ilike, inArray, isNotNull, isNull, lte, ne, or, sql, type SQL } from "drizzle-orm";
import {
  db,
  users,
  aiUsage,
  expoEvents,
  expoEventSources,
  expoEventUpdates,
  expoAiAnalyses,
  expoRuns,
  expoQueries,
  expoSources,
  expoActions,
  expoNotes,
  expoNotifications,
  expoPages,
} from "@crm/db";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { env } from "../config/env.js";
import { logAudit } from "../services/jobService.js";
import { claudeAllowed, currentMonth } from "../services/aiBudget.js";
import { getExpoConfig, saveExpoConfig, DEFAULT_CONFIG, type ExpoConfig } from "../expo/settings.js";
import { currentRun, searchesToday, startRun, type RunType } from "../expo/runner.js";
import { generateReport, scoreAndReport, type RunCtx } from "../expo/events.js";
import { addDays, canonicalizeUrl, todayIst } from "../expo/util.js";

/**
 * The Expo section's API. Mounted behind requireAuth + requireSection("EXPO") in app.ts; settings,
 * source approval and suggestion approval are for the admin (ADMIN_EMAIL) only. Pipeline changes,
 * edits and decisions are audit-logged (blueprint §22).
 */
export const expoRouter = Router();

const isAdmin = (req: Request) => req.user?.email === env.ADMIN_EMAIL;
function adminOnly(req: Request, _res: Response, next: NextFunction) {
  if (!isAdmin(req)) throw new HttpError(403, "Only the admin can change this");
  next();
}

const PIPELINE = ["DISCOVERED", "ANALYZED", "SHORTLISTED", "ORGANIZER_CONTACTED", "PROPOSAL_RECEIVED", "APPROVED", "BOOKED", "ATTENDED", "FOLLOW_UP", "REJECTED", "NOT_RELEVANT", "CANCELLED", "POSTPONED", "ARCHIVED"] as const;
const EXPO_FEATURES = ["expo-search", "expo-extract", "expo-score", "expo-report", "expo-suggest"];

function adHocCtx(cfg: ExpoConfig): RunCtx {
  return { runId: null, cfg, addCost: () => {}, log: () => {}, counts: { newEvents: 0, updated: 0, duplicates: 0 }, scoringsLeft: 1 };
}

// ---------- Dashboard ----------
expoRouter.get(
  "/dashboard",
  asyncHandler(async (_req, res) => {
    const cfg = await getExpoConfig();
    const today = todayIst();
    const live = sql`${expoEvents.pipelineStatus} not in ('REJECTED','NOT_RELEVANT','CANCELLED','ARCHIVED')`;
    // Dated events from today on (for the "next N days" counts)…
    const open = and(gte(expoEvents.startDate, today), live);
    // …and every event that isn't over, including ones whose date isn't confirmed yet — an undated
    // event can still be the best opportunity (or need verifying), so it must not drop out.
    const active = and(or(isNull(expoEvents.startDate), gte(sql`coalesce(${expoEvents.endDate}, ${expoEvents.startDate})`, today)), live);
    const count = async (where: SQL | undefined) => (await db.select({ n: sql<number>`count(*)::int` }).from(expoEvents).where(where))[0].n;
    const scoreOf = (k: string) => sql<number>`coalesce((${expoEvents.scores}->${k}->>'score')::int, 0)`;
    const [upcoming30, upcoming90, upcoming180, newThisWeek, highPriority, equity, aif, distribution, unverified] = await Promise.all([
      count(and(open, lte(expoEvents.startDate, addDays(today, 30)))),
      count(and(open, lte(expoEvents.startDate, addDays(today, 90)))),
      count(and(open, lte(expoEvents.startDate, addDays(today, 180)))),
      count(gte(expoEvents.firstDiscoveredAt, sql`now() - interval '7 days'`)),
      count(and(active, gte(expoEvents.overallScore, cfg.bands.high))),
      count(and(active, sql`${scoreOf("equity")} >= ${cfg.alerts.strongProduct}`)),
      count(and(active, sql`${scoreOf("aif")} >= ${cfg.alerts.strongProduct}`)),
      count(and(active, sql`${scoreOf("distribution")} >= ${cfg.alerts.strongProduct}`)),
      count(and(active, eq(expoEvents.verificationStatus, "UNVERIFIED"))),
    ]);
    const top = await db.select().from(expoEvents).where(and(active, isNotNull(expoEvents.overallScore))).orderBy(sql`${expoEvents.overallScore} desc nulls last`, sql`${expoEvents.startDate} asc nulls last`).limit(8);
    const deadlines = await db
      .select({ id: expoEvents.id, name: expoEvents.name, registrationDeadline: expoEvents.registrationDeadline, city: expoEvents.city })
      .from(expoEvents)
      .where(and(isNotNull(expoEvents.registrationDeadline), gte(expoEvents.registrationDeadline, today), lte(expoEvents.registrationDeadline, addDays(today, 30))))
      .orderBy(asc(expoEvents.registrationDeadline))
      .limit(10);
    const byCity = await db.select({ label: sql<string>`coalesce(${expoEvents.city}, 'Unknown')`, n: sql<number>`count(*)::int` }).from(expoEvents).where(open).groupBy(sql`1`).orderBy(desc(sql`2`)).limit(10);
    const byCategory = await db.execute(sql`select c as label, count(*)::int as n from ${expoEvents}, jsonb_array_elements_text(${expoEvents.categories}) c where ${expoEvents.startDate} >= ${today} group by c order by 2 desc limit 10`);
    const pipeline = await db.select({ status: expoEvents.pipelineStatus, n: sql<number>`count(*)::int` }).from(expoEvents).groupBy(expoEvents.pipelineStatus);
    const [lastRun] = await db.select().from(expoRuns).orderBy(desc(expoRuns.startedAt)).limit(1);
    res.json({
      kpis: { upcoming30, upcoming90, upcoming180, newThisWeek, highPriority, equity, aif, distribution, unverified },
      thresholds: { high: cfg.bands.high, strong: cfg.alerts.strongProduct },
      top,
      deadlines,
      byCity,
      byCategory: byCategory.rows,
      pipeline,
      lastRun: lastRun ?? null,
      running: currentRun(),
    });
  }),
);

// ---------- AI Event Radar ----------
expoRouter.get(
  "/radar",
  asyncHandler(async (_req, res) => {
    const discovered = await db.select().from(expoEvents).where(gte(expoEvents.firstDiscoveredAt, sql`now() - interval '14 days'`)).orderBy(desc(expoEvents.firstDiscoveredAt)).limit(40);
    const changes = await db
      .select({ id: expoEventUpdates.id, eventId: expoEventUpdates.eventId, name: expoEvents.name, field: expoEventUpdates.field, oldValue: expoEventUpdates.oldValue, newValue: expoEventUpdates.newValue, changeType: expoEventUpdates.changeType, needsReview: expoEventUpdates.needsReview, detectedAt: expoEventUpdates.detectedAt, sourceUrl: expoEventUpdates.sourceUrl })
      .from(expoEventUpdates)
      .innerJoin(expoEvents, eq(expoEvents.id, expoEventUpdates.eventId))
      .where(and(ne(expoEventUpdates.changeType, "new_source"), gte(expoEventUpdates.detectedAt, sql`now() - interval '30 days'`)))
      .orderBy(desc(expoEventUpdates.detectedAt))
      .limit(60);
    const alerts = await db.select().from(expoNotifications).orderBy(desc(expoNotifications.createdAt)).limit(30);
    const runs = await db.select().from(expoRuns).orderBy(desc(expoRuns.startedAt)).limit(8);
    const [lastOk] = await db.select().from(expoRuns).where(inArray(expoRuns.status, ["DONE", "PARTIAL"])).orderBy(desc(expoRuns.startedAt)).limit(1);
    res.json({ discovered, changes, alerts, runs, lastSuccessfulRun: lastOk ?? null, running: currentRun() });
  }),
);

// ---------- Event Explorer / Opportunities / Calendar ----------
const ListQuery = z.object({
  q: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  category: z.string().optional(),
  audience: z.string().optional(),
  product: z.enum(["equity", "aif", "distribution"]).optional(),
  minScore: z.coerce.number().optional(),
  verification: z.string().optional(),
  status: z.string().optional(),
  participation: z.string().optional(),
  maxCost: z.coerce.number().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  includePast: z.enum(["true", "false"]).optional(),
  sort: z.enum(["date", "overall", "equity", "aif", "distribution", "discovered", "name"]).default("date"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

// The product labels the AI uses in its recommendation (Prompt C).
const PRODUCT_LABEL = { equity: "Equity Basket", aif: "AIF", distribution: "Distribution Partnership" } as const;

function listWhere(f: z.infer<typeof ListQuery>, goodFrom: number): SQL | undefined {
  const c: (SQL | undefined)[] = [];
  if (f.q) {
    const like = `%${f.q}%`;
    c.push(or(ilike(expoEvents.name, like), ilike(expoEvents.organizer, like), ilike(expoEvents.venue, like), ilike(expoEvents.description, like)));
  }
  if (f.city) c.push(ilike(expoEvents.city, f.city));
  if (f.state) c.push(ilike(expoEvents.state, f.state));
  if (f.category) c.push(sql`${expoEvents.categories} ? ${f.category}`);
  if (f.audience) c.push(sql`exists (select 1 from jsonb_array_elements_text(${expoEvents.audienceSegments}) a where a ilike ${"%" + f.audience + "%"})`);
  if (f.product && f.minScore != null) c.push(sql`coalesce((${expoEvents.scores}->${f.product}->>'score')::int, 0) >= ${f.minScore}`);
  // A product on its own means "events that suit this product": recommended for it, or scoring at
  // least "moderate" for it — not every event sorted by that score (an AIF page listing an equity
  // event was the bug this prevents).
  else if (f.product)
    c.push(
      or(
        sql`${expoEvents.recommendation}->'products' ? ${PRODUCT_LABEL[f.product]}`,
        sql`coalesce((${expoEvents.scores}->${f.product}->>'score')::int, 0) >= ${goodFrom}`,
      ),
    );
  else if (f.minScore != null) c.push(gte(expoEvents.overallScore, f.minScore));
  if (f.verification) c.push(inArray(expoEvents.verificationStatus, f.verification.split(",")));
  if (f.status) c.push(inArray(expoEvents.pipelineStatus, f.status.split(",")));
  if (f.participation) c.push(sql`${expoEvents.recommendation}->'participation' ? ${f.participation}`);
  // Rupee prices only (a price in another currency isn't comparable), and an unknown price isn't
  // "within budget".
  if (f.maxCost != null) c.push(sql`${expoEvents.ticketPrice} is not null and coalesce(upper(${expoEvents.currency}), 'INR') = 'INR' and ${expoEvents.ticketPrice} <= ${f.maxCost}`);
  if (f.from) c.push(gte(expoEvents.startDate, f.from));
  if (f.to) c.push(lte(expoEvents.startDate, f.to));
  if (f.includePast !== "true" && !f.from) c.push(or(isNull(expoEvents.startDate), gte(sql`coalesce(${expoEvents.endDate}, ${expoEvents.startDate})`, todayIst())));
  return c.length ? and(...c) : undefined;
}

function listOrder(sort: string) {
  const score = (k: string) => sql`coalesce((${expoEvents.scores}->${k}->>'score')::int, -1) desc`;
  switch (sort) {
    case "overall":
      return [sql`${expoEvents.overallScore} desc nulls last`, asc(expoEvents.startDate)];
    case "equity":
    case "aif":
    case "distribution":
      return [score(sort), asc(expoEvents.startDate)];
    case "discovered":
      return [desc(expoEvents.firstDiscoveredAt)];
    case "name":
      return [asc(expoEvents.name)];
    default:
      return [sql`${expoEvents.startDate} asc nulls last`, desc(expoEvents.overallScore)];
  }
}

expoRouter.get(
  "/events",
  asyncHandler(async (req, res) => {
    const f = ListQuery.parse(req.query);
    const where = listWhere(f, (await getExpoConfig()).bands.moderate);
    const rows = await db.select().from(expoEvents).where(where).orderBy(...listOrder(f.sort)).limit(f.pageSize).offset((f.page - 1) * f.pageSize);
    const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(expoEvents).where(where);
    const cities = await db.selectDistinct({ city: expoEvents.city }).from(expoEvents).where(isNotNull(expoEvents.city)).orderBy(asc(expoEvents.city));
    const states = await db.selectDistinct({ state: expoEvents.state }).from(expoEvents).where(isNotNull(expoEvents.state)).orderBy(asc(expoEvents.state));
    res.json({ events: rows, total, facets: { cities: cities.map((c) => c.city), states: states.map((s) => s.state) } });
  }),
);

expoRouter.get(
  "/calendar",
  asyncHandler(async (req, res) => {
    const { from, to } = z.object({ from: z.string(), to: z.string() }).parse(req.query);
    const events = await db
      .select({ id: expoEvents.id, name: expoEvents.name, startDate: expoEvents.startDate, endDate: expoEvents.endDate, city: expoEvents.city, categories: expoEvents.categories, pipelineStatus: expoEvents.pipelineStatus, verificationStatus: expoEvents.verificationStatus, overallScore: expoEvents.overallScore, priority: expoEvents.priority, recommendation: expoEvents.recommendation, registrationDeadline: expoEvents.registrationDeadline })
      .from(expoEvents)
      .where(or(and(lte(expoEvents.startDate, to), gte(sql`coalesce(${expoEvents.endDate}, ${expoEvents.startDate})`, from)), and(gte(expoEvents.registrationDeadline, from), lte(expoEvents.registrationDeadline, to))))
      .orderBy(asc(expoEvents.startDate));
    res.json({ events });
  }),
);

// ---------- Event detail and actions ----------
async function eventOr404(id: string) {
  const [e] = await db.select().from(expoEvents).where(eq(expoEvents.id, id)).limit(1);
  if (!e) throw new HttpError(404, "Event not found");
  return e;
}

expoRouter.get(
  "/events/:id",
  asyncHandler(async (req, res) => {
    const e = await eventOr404(req.params.id);
    const [sources, updates, actions, notes, analyses, team] = await Promise.all([
      db.select().from(expoEventSources).where(eq(expoEventSources.eventId, e.id)).orderBy(desc(expoEventSources.credibility)),
      db.select().from(expoEventUpdates).where(eq(expoEventUpdates.eventId, e.id)).orderBy(desc(expoEventUpdates.detectedAt)),
      db.select().from(expoActions).where(eq(expoActions.eventId, e.id)).orderBy(asc(expoActions.status), asc(expoActions.dueDate)),
      db.select({ id: expoNotes.id, note: expoNotes.note, createdAt: expoNotes.createdAt, userName: users.name }).from(expoNotes).leftJoin(users, eq(users.id, expoNotes.userId)).where(eq(expoNotes.eventId, e.id)).orderBy(desc(expoNotes.createdAt)),
      db.select({ id: expoAiAnalyses.id, kind: expoAiAnalyses.kind, model: expoAiAnalyses.model, createdAt: expoAiAnalyses.createdAt }).from(expoAiAnalyses).where(eq(expoAiAnalyses.eventId, e.id)).orderBy(desc(expoAiAnalyses.createdAt)),
      // People who can be owners: anyone with access to the Expo section.
      db.select({ id: users.id, name: users.name, email: users.email, sections: users.sections }).from(users).where(eq(users.status, "APPROVED")),
    ]);
    const editions = e.seriesId ? await db.select({ id: expoEvents.id, name: expoEvents.name, startDate: expoEvents.startDate, city: expoEvents.city }).from(expoEvents).where(and(eq(expoEvents.seriesId, e.seriesId), ne(expoEvents.id, e.id))).orderBy(desc(expoEvents.startDate)) : [];
    const duplicateOf = e.possibleDuplicateOf ? (await db.select({ id: expoEvents.id, name: expoEvents.name, startDate: expoEvents.startDate, city: expoEvents.city }).from(expoEvents).where(eq(expoEvents.id, e.possibleDuplicateOf)).limit(1))[0] ?? null : null;
    res.json({
      event: e,
      sources,
      updates,
      actions,
      notes,
      analyses,
      editions,
      duplicateOf,
      owners: team.filter((u) => u.email === env.ADMIN_EMAIL || (u.sections ?? []).includes("EXPO")).map(({ id, name, email }) => ({ id, name, email })),
      config: { bands: (await getExpoConfig()).bands, costAssumptions: (await getExpoConfig()).costAssumptions },
    });
  }),
);

const FACT_FIELDS = ["name", "description", "startDate", "endDate", "city", "state", "venue", "organizer", "officialUrl", "registrationUrl", "exhibitorUrl", "sponsorshipUrl", "speakingUrl", "registrationDeadline", "ticketPrice", "exhibitionPrice", "sponsorshipPrice", "currency", "eventStatus"] as const;
const EventPatch = z.object({
  pipelineStatus: z.enum(PIPELINE).optional(),
  ownerId: z.string().uuid().nullable().optional(),
  nextAction: z.string().max(500).nullable().optional(),
  nextActionDue: z.string().nullable().optional(),
  rejectionReason: z.string().max(1000).nullable().optional(),
  costs: z.record(z.unknown()).optional(),
  roiAssumptions: z.record(z.unknown()).optional(),
  outcome: z.record(z.unknown()).nullable().optional(),
  // Manual corrections of facts: logged as changes with source "manual".
  facts: z.record(z.union([z.string(), z.number(), z.null()])).optional(),
});

expoRouter.patch(
  "/events/:id",
  asyncHandler(async (req, res) => {
    const e = await eventOr404(req.params.id);
    const body = EventPatch.parse(req.body);
    if (body.pipelineStatus && ["REJECTED", "NOT_RELEVANT"].includes(body.pipelineStatus) && !(body.rejectionReason ?? e.rejectionReason)) {
      throw new HttpError(400, "Give a reason when rejecting — it's kept so future scoring can learn from it.");
    }
    if (body.pipelineStatus === "SHORTLISTED" && !(body.ownerId ?? e.ownerId)) {
      throw new HttpError(400, "Assign an owner when shortlisting (blueprint: every shortlist has an owner, next action and due date).");
    }
    const set: Partial<typeof expoEvents.$inferInsert> = { updatedAt: new Date() };
    for (const k of ["pipelineStatus", "ownerId", "nextAction", "nextActionDue", "rejectionReason", "costs", "roiAssumptions", "outcome"] as const) {
      if (body[k] !== undefined) (set as Record<string, unknown>)[k] = body[k];
    }
    const changes: (typeof expoEventUpdates.$inferInsert)[] = [];
    if (body.facts) {
      for (const [k, v] of Object.entries(body.facts)) {
        if (!(FACT_FIELDS as readonly string[]).includes(k)) continue;
        const prev = (e as Record<string, unknown>)[k];
        if (String(prev ?? "") === String(v ?? "")) continue;
        (set as Record<string, unknown>)[k] = v;
        changes.push({ eventId: e.id, field: k, oldValue: prev == null ? null : String(prev), newValue: v == null ? null : String(v), changeType: "manual", sourceUrl: `manual edit by ${req.user!.email}` });
      }
      if (body.facts.officialUrl !== undefined) set.canonicalUrl = canonicalizeUrl(String(body.facts.officialUrl ?? ""));
    }
    await db.update(expoEvents).set(set).where(eq(expoEvents.id, e.id));
    if (changes.length) await db.insert(expoEventUpdates).values(changes);
    await logAudit({ userId: req.user!.id, action: "EXPO_EVENT_UPDATE", entityType: "expo_event", entityId: e.id, details: { ...body, from: e.pipelineStatus } });
    res.json({ ok: true });
  }),
);

expoRouter.post(
  "/events/:id/notes",
  asyncHandler(async (req, res) => {
    const e = await eventOr404(req.params.id);
    const { note } = z.object({ note: z.string().trim().min(1).max(4000) }).parse(req.body);
    await db.insert(expoNotes).values({ eventId: e.id, userId: req.user!.id, note });
    res.json({ ok: true });
  }),
);

expoRouter.post(
  "/events/:id/actions",
  asyncHandler(async (req, res) => {
    const e = await eventOr404(req.params.id);
    const a = z.object({ actionType: z.string().trim().min(1).max(200), ownerId: z.string().uuid().nullable().optional(), dueDate: z.string().nullable().optional() }).parse(req.body);
    await db.insert(expoActions).values({ eventId: e.id, actionType: a.actionType, ownerId: a.ownerId ?? null, dueDate: a.dueDate ?? null, createdBy: req.user!.id });
    await logAudit({ userId: req.user!.id, action: "EXPO_ACTION_CREATE", entityType: "expo_event", entityId: e.id, details: a });
    res.json({ ok: true });
  }),
);

expoRouter.patch(
  "/actions/:id",
  asyncHandler(async (req, res) => {
    const a = z.object({ status: z.enum(["OPEN", "DONE", "CANCELLED"]), outcome: z.string().max(2000).nullable().optional() }).parse(req.body);
    await db.update(expoActions).set({ status: a.status, outcome: a.outcome ?? null, completedAt: a.status === "DONE" ? new Date() : null }).where(eq(expoActions.id, req.params.id));
    await logAudit({ userId: req.user!.id, action: "EXPO_ACTION_UPDATE", entityType: "expo_action", entityId: req.params.id, details: a });
    res.json({ ok: true });
  }),
);

// AI on demand: rescore, or (re)write the decision brief.
expoRouter.post(
  "/events/:id/:aiAction(rescore|report)",
  asyncHandler(async (req, res) => {
    const e = await eventOr404(req.params.id);
    if (!(await claudeAllowed())) throw new HttpError(409, "This month's AI budget is reached — see AI budget.");
    const cfg = await getExpoConfig();
    if (req.params.aiAction === "rescore") await scoreAndReport(e.id, adHocCtx(cfg), true);
    else await generateReport(e.id, cfg, () => {});
    res.json({ ok: true });
  }),
);

// Possible-duplicate review: merge into the other event, or confirm they're different.
expoRouter.post(
  "/events/:id/duplicate",
  asyncHandler(async (req, res) => {
    const e = await eventOr404(req.params.id);
    const { action } = z.object({ action: z.enum(["merge", "not_duplicate"]) }).parse(req.body);
    if (!e.possibleDuplicateOf) throw new HttpError(400, "This event isn't flagged as a possible duplicate.");
    if (action === "not_duplicate") {
      await db.update(expoEvents).set({ possibleDuplicateOf: null }).where(eq(expoEvents.id, e.id));
    } else {
      const target = e.possibleDuplicateOf;
      await db.update(expoEventSources).set({ eventId: target }).where(eq(expoEventSources.eventId, e.id));
      await db.update(expoNotes).set({ eventId: target }).where(eq(expoNotes.eventId, e.id));
      await db.update(expoActions).set({ eventId: target }).where(eq(expoActions.eventId, e.id));
      await db.update(expoPages).set({ eventId: target }).where(eq(expoPages.eventId, e.id));
      await db.insert(expoEventUpdates).values({ eventId: target, field: "merged", oldValue: e.name, newValue: e.id, changeType: "other", sourceUrl: `merged by ${req.user!.email}` });
      await db.delete(expoEvents).where(eq(expoEvents.id, e.id));
    }
    await logAudit({ userId: req.user!.id, action: "EXPO_DUPLICATE_" + action.toUpperCase(), entityType: "expo_event", entityId: e.id, details: { into: e.possibleDuplicateOf } });
    res.json({ ok: true, mergedInto: action === "merge" ? e.possibleDuplicateOf : null });
  }),
);

// ---------- Pipeline ----------
expoRouter.get(
  "/pipeline",
  asyncHandler(async (_req, res) => {
    const events = await db
      .select({ id: expoEvents.id, name: expoEvents.name, startDate: expoEvents.startDate, city: expoEvents.city, pipelineStatus: expoEvents.pipelineStatus, overallScore: expoEvents.overallScore, priority: expoEvents.priority, ownerId: expoEvents.ownerId, nextAction: expoEvents.nextAction, nextActionDue: expoEvents.nextActionDue, ownerName: users.name, recommendation: expoEvents.recommendation })
      .from(expoEvents)
      .leftJoin(users, eq(users.id, expoEvents.ownerId))
      .where(or(ne(expoEvents.pipelineStatus, "DISCOVERED"), gte(expoEvents.overallScore, 0)))
      .orderBy(sql`${expoEvents.startDate} asc nulls last`);
    res.json({ events, stages: PIPELINE });
  }),
);

// ---------- Sources & search runs ----------
expoRouter.get(
  "/runs",
  asyncHandler(async (_req, res) => {
    const cfg = await getExpoConfig();
    const runs = await db.select().from(expoRuns).orderBy(desc(expoRuns.startedAt)).limit(50);
    const queries = await db.select().from(expoQueries).orderBy(desc(expoQueries.executedAt)).limit(100);
    const [spend] = await db.select({ inr: sql<number>`coalesce(sum(${aiUsage.costInr}), 0)::float8` }).from(aiUsage).where(and(eq(aiUsage.month, currentMonth()), inArray(aiUsage.feature, EXPO_FEATURES)));
    const [verified] = await db.select({ n: sql<number>`count(*)::int` }).from(expoEvents).where(and(inArray(expoEvents.verificationStatus, ["VERIFIED", "DATE_CONFIRMED"]), gte(expoEvents.firstDiscoveredAt, sql`date_trunc('month', now())`)));
    const [highScore] = await db.select({ n: sql<number>`count(*)::int` }).from(expoEvents).where(and(gte(expoEvents.overallScore, cfg.bands.high), gte(expoEvents.firstDiscoveredAt, sql`date_trunc('month', now())`)));
    const pageStats = await db.select({ status: expoPages.status, n: sql<number>`count(*)::int` }).from(expoPages).groupBy(expoPages.status);
    const recentRuns = runs.slice(0, 20);
    const failedSearches = queries.slice(0, 30).filter((q) => q.status === "FAILED").length;
    res.json({
      runs,
      queries,
      metrics: {
        searchesToday: await searchesToday(),
        searchesPerDay: cfg.budgets.maxSearchesPerDay,
        monthSpendInr: spend.inr,
        verifiedThisMonth: verified.n,
        highScoreThisMonth: highScore.n,
        costPerVerifiedEvent: verified.n ? spend.inr / verified.n : null,
        costPerHighScore: highScore.n ? spend.inr / highScore.n : null,
        duplicateRate: recentRuns.reduce((a, r) => a + r.duplicatesCount, 0) / Math.max(1, recentRuns.reduce((a, r) => a + r.extractedCount, 0)),
        pages: pageStats,
      },
      providerHealth: { search: failedSearches === 0 ? "ok" : failedSearches > 5 ? "failing" : "degraded", failedRecentSearches: failedSearches, aiBudgetOk: await claudeAllowed() },
      running: currentRun(),
    });
  }),
);

expoRouter.get(
  "/runs/:id",
  asyncHandler(async (req, res) => {
    const [run] = await db.select().from(expoRuns).where(eq(expoRuns.id, req.params.id)).limit(1);
    if (!run) throw new HttpError(404, "Run not found");
    const queries = await db.select().from(expoQueries).where(eq(expoQueries.runId, run.id)).orderBy(asc(expoQueries.executedAt));
    res.json({ run, queries });
  }),
);

// Budget preview for the manual Run Discovery button.
expoRouter.get(
  "/runs-preview",
  asyncHandler(async (_req, res) => {
    const cfg = await getExpoConfig();
    const used = await searchesToday();
    const left = Math.max(0, cfg.budgets.maxSearchesPerDay - used);
    const searches = Math.min(left, cfg.budgets.maxSearchesPerRun);
    res.json({
      searchesLeftToday: left,
      searches,
      maxPages: cfg.budgets.maxPagesPerRun,
      // Rough: ~₹1 per search, ~₹0.2 per page read, ~₹3 per event scored.
      estimateInr: { low: Math.round(searches * 0.9), high: Math.round(searches * 1.2 + cfg.budgets.maxPagesPerRun * 0.3 + cfg.budgets.maxScoringsPerRun * 3.5) },
      aiBudgetOk: await claudeAllowed(),
      running: currentRun(),
    });
  }),
);

expoRouter.post(
  "/runs",
  asyncHandler(async (req, res) => {
    const { type } = z.object({ type: z.enum(["manual", "monitor", "reverify", "deadline", "rescore", "suggest", "long_horizon", "rotation"]) }).parse(req.body);
    try {
      const runId = await startRun(type as RunType, { userId: req.user!.id });
      await logAudit({ userId: req.user!.id, action: "EXPO_RUN_START", entityType: "expo_run", entityId: runId, details: { type } });
      res.json({ runId });
    } catch (err) {
      throw new HttpError(409, (err as Error).message);
    }
  }),
);

// Human-submitted events (Layer 6): paste a link; the same pipeline reads, verifies and scores it.
expoRouter.post(
  "/submit",
  asyncHandler(async (req, res) => {
    const { url } = z.object({ url: z.string().url("Paste a full web address, starting with https://") }).parse(req.body);
    if (!/^https?:/i.test(url)) throw new HttpError(400, "Only web links can be submitted");
    try {
      const runId = await startRun("url", { userId: req.user!.id, url });
      await logAudit({ userId: req.user!.id, action: "EXPO_URL_SUBMIT", entityType: "expo_run", entityId: runId, details: { url } });
      res.json({ runId });
    } catch (err) {
      throw new HttpError(409, (err as Error).message);
    }
  }),
);

expoRouter.get(
  "/sources",
  asyncHandler(async (_req, res) => {
    res.json({ sources: await db.select().from(expoSources).orderBy(asc(expoSources.status), asc(expoSources.priority), asc(expoSources.name)) });
  }),
);

const SourceBody = z.object({
  name: z.string().trim().min(2).max(200),
  url: z.string().url(),
  sourceType: z.enum(["organizer", "association", "exchange", "platform", "news", "other"]),
  method: z.enum(["page", "rss", "sitemap"]).default("page"),
  priority: z.coerce.number().int().min(1).max(3).default(2),
  cadenceDays: z.coerce.number().int().min(1).max(30).default(2),
  notes: z.string().max(1000).optional(),
});

// Anyone in Expo can propose a source; only the admin makes it active.
expoRouter.post(
  "/sources",
  asyncHandler(async (req, res) => {
    const s = SourceBody.parse(req.body);
    const [row] = await db.insert(expoSources).values({ ...s, status: isAdmin(req) ? "ACTIVE" : "PROPOSED" }).onConflictDoNothing().returning();
    if (!row) throw new HttpError(409, "That source is already in the list");
    res.json({ source: row });
  }),
);

expoRouter.patch(
  "/sources/:id",
  adminOnly,
  asyncHandler(async (req, res) => {
    const patch = SourceBody.partial().extend({ status: z.enum(["ACTIVE", "PAUSED", "REJECTED", "PROPOSED"]).optional() }).parse(req.body);
    await db.update(expoSources).set(patch).where(eq(expoSources.id, req.params.id));
    await logAudit({ userId: req.user!.id, action: "EXPO_SOURCE_UPDATE", entityType: "expo_source", entityId: req.params.id, details: patch });
    res.json({ ok: true });
  }),
);

expoRouter.delete(
  "/sources/:id",
  adminOnly,
  asyncHandler(async (req, res) => {
    await db.delete(expoSources).where(eq(expoSources.id, req.params.id));
    res.json({ ok: true });
  }),
);

// ---------- Notifications ----------
expoRouter.get(
  "/notifications",
  asyncHandler(async (_req, res) => {
    const items = await db.select().from(expoNotifications).orderBy(desc(expoNotifications.createdAt)).limit(100);
    const [{ unread }] = await db.select({ unread: sql<number>`count(*)::int` }).from(expoNotifications).where(isNull(expoNotifications.readAt));
    res.json({ items, unread });
  }),
);

expoRouter.post(
  "/notifications/read",
  asyncHandler(async (req, res) => {
    const { ids } = z.object({ ids: z.array(z.string().uuid()).optional() }).parse(req.body);
    await db.update(expoNotifications).set({ readAt: new Date() }).where(and(isNull(expoNotifications.readAt), ids?.length ? inArray(expoNotifications.id, ids) : undefined));
    res.json({ ok: true });
  }),
);

// ---------- Settings (admin) and suggestions ----------
expoRouter.get(
  "/settings",
  asyncHandler(async (req, res) => {
    const [suggestions] = await db.select().from(expoAiAnalyses).where(eq(expoAiAnalyses.kind, "suggestions")).orderBy(desc(expoAiAnalyses.createdAt)).limit(1);
    res.json({ config: await getExpoConfig(), defaults: DEFAULT_CONFIG, suggestions: suggestions ?? null, canEdit: isAdmin(req) });
  }),
);

const ConfigBody = z.object({
  weights: z.object({ equity: z.record(z.number().min(0)), aif: z.record(z.number().min(0)), distribution: z.record(z.number().min(0)) }),
  bands: z.object({ excellent: z.number(), high: z.number(), moderate: z.number(), low: z.number() }),
  lowConfidencePenalty: z.number().min(0).max(50),
  cities: z.object({ tier1: z.array(z.string()), gujarat: z.array(z.string()), additional: z.array(z.string()) }),
  queries: z.array(z.object({ text: z.string().trim().min(3).max(200), category: z.string(), tier: z.enum(["core", "rotation", "long"]) })).max(200),
  budgets: z.object({ maxSearchesPerDay: z.number().int().min(0).max(200), maxSearchesPerRun: z.number().int().min(0).max(100), maxPagesPerRun: z.number().int().min(0).max(100), maxScoringsPerRun: z.number().int().min(0).max(100) }),
  schedule: z.object({ enabled: z.boolean(), dailyHourIst: z.number().int().min(0).max(23), weeklyDayIst: z.number().int().min(0).max(6) }),
  alerts: z.object({ highScore: z.number(), strongProduct: z.number(), deadlineDays: z.number().int().min(1), soonDays: z.number().int().min(1), email: z.boolean() }),
  costAssumptions: z.object({ originCity: z.string(), travelPerPersonInr: z.number().min(0), hotelPerNightInr: z.number().min(0), staffPerDayInr: z.number().min(0), people: z.number().int().min(1) }),
  models: z.object({ extraction: z.string(), scoring: z.string(), search: z.string() }),
});

expoRouter.put(
  "/settings",
  adminOnly,
  asyncHandler(async (req, res) => {
    const config = ConfigBody.parse(req.body) as ExpoConfig;
    const b = config.bands;
    if (!(b.excellent > b.high && b.high > b.moderate && b.moderate > b.low)) throw new HttpError(400, "Priority bands must go down in order: excellent > high > moderate > low.");
    await saveExpoConfig(config, req.user!.id);
    await logAudit({ userId: req.user!.id, action: "EXPO_SETTINGS_UPDATE", entityType: "expo_settings", entityId: "config" });
    res.json({ ok: true });
  }),
);

// ---------- Learning: post-event outcomes vs AI recommendations (§20) ----------
expoRouter.get(
  "/learning",
  asyncHandler(async (_req, res) => {
    const done = await db
      .select({ id: expoEvents.id, name: expoEvents.name, startDate: expoEvents.startDate, city: expoEvents.city, categories: expoEvents.categories, overallScore: expoEvents.overallScore, scores: expoEvents.scores, recommendation: expoEvents.recommendation, outcome: expoEvents.outcome, pipelineStatus: expoEvents.pipelineStatus })
      .from(expoEvents)
      .where(isNotNull(expoEvents.outcome))
      .orderBy(desc(expoEvents.startDate));
    const rejected = await db.select({ id: expoEvents.id, name: expoEvents.name, overallScore: expoEvents.overallScore, rejectionReason: expoEvents.rejectionReason }).from(expoEvents).where(inArray(expoEvents.pipelineStatus, ["REJECTED", "NOT_RELEVANT"])).orderBy(desc(expoEvents.updatedAt)).limit(50);
    res.json({ outcomes: done, rejected });
  }),
);

