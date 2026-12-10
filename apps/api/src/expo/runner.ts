import { and, asc, eq, gte, inArray, isNotNull, lte, lt, or, sql, isNull, desc } from "drizzle-orm";
import { db, expoRuns, expoQueries, expoPages, expoSources, expoEvents, expoAiAnalyses } from "@crm/db";
import { claudeAllowed } from "../services/aiBudget.js";
import { getExpoConfig, type ExpoConfig } from "./settings.js";
import { fetchPage, feedLinks, PageBlockedError } from "./pages.js";
import { extractEvents, suggest, webSearch, PROMPT_VERSION, type SearchResult } from "./ai.js";
import { scoreAndReport, upsertExtracted, type RunCtx } from "./events.js";
import { deadlineAndUpcomingAlerts } from "./alerts.js";
import { addDays, canonicalizeUrl, domainOf, todayIst } from "./util.js";

/**
 * Runs Expo's discovery pipeline (blueprint §6): plan → search → filter → read → extract → verify
 * → dedupe → upsert → score → alert, with per-run and per-day budgets (§21). One run at a time.
 * Run types: manual/core/rotation/long_horizon (web search), monitor (watched sources), url (a
 * pasted link), reverify (re-read upcoming events' official pages), deadline (alerts), rescore,
 * suggest (Prompt E).
 */
export type RunType = "manual" | "core" | "rotation" | "long_horizon" | "monitor" | "url" | "reverify" | "deadline" | "rescore" | "suggest";

let running: string | null = null;
export const currentRun = () => running;

const SKIP_DOMAINS = ["youtube.com", "facebook.com", "instagram.com", "twitter.com", "x.com", "linkedin.com", "wikipedia.org", "naukri.com", "indeed.com", "glassdoor", "play.google.com", "apps.apple.com", "quora.com", "reddit.com", "pinterest."];
const SKIP_WORDS = /\b(job|jobs|career|careers|hiring|vacanc|recruit|internship|salary|admission|course fee)\b/i;
const EVENT_WORDS = /\b(conference|summit|expo|exhibition|convention|forum|congress|meet|meetup|seminar|conclave|awards|fest|festival|trade show|investor day|roadshow|event|events)\b/i;

function candidateScore(r: { url: string; title: string }): number | null {
  const domain = domainOf(r.url) ?? "";
  if (SKIP_DOMAINS.some((d) => domain.includes(d))) return null;
  if (/\.(pdf|docx?|xlsx?|pptx?|zip|jpg|png)(\?|$)/i.test(r.url)) return null;
  const text = `${r.title} ${r.url}`;
  if (SKIP_WORDS.test(text)) return null;
  let score = 0;
  if (EVENT_WORDS.test(text)) score += 3;
  if (/\b(2026|2027)\b/.test(text)) score += 2;
  if (/regist|exhibit|sponsor|delegate|agenda|tickets?/i.test(text)) score += 1;
  if (/\b(IFA|MFD|mutual fund|distributor|wealth|HNI|family office|AIF|alternative|fintech|investor|stock market|trading|capital market)\b/i.test(text)) score += 2;
  return score;
}

async function searchesToday(): Promise<number> {
  const startIst = new Date(`${todayIst()}T00:00:00+05:30`);
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(expoQueries).where(and(eq(expoQueries.provider, "claude-web-search"), gte(expoQueries.executedAt, startIst)));
  return row?.n ?? 0;
}

function planQueries(type: RunType, cfg: ExpoConfig): { text: string; category: string; city: string | null; horizon: string }[] {
  const cities = [...cfg.cities.tier1, ...cfg.cities.gujarat, ...cfg.cities.additional];
  const dayOfYear = Math.floor((Date.now() - Date.UTC(new Date().getUTCFullYear(), 0, 0)) / 86_400_000);
  const fill = (q: { text: string; category: string }, city: string | null, horizon: string) => ({ text: q.text.replace("{city}", city ?? "India"), category: q.category, city, horizon });
  // "{month}" queries expand to this month and next, e.g. "… November 2026" and "… December 2026".
  const monthName = (offset: number) => {
    const d = new Date(Date.now() + 5.5 * 3600_000);
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + offset);
    return d.toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  };
  const expandMonth = (qs: { text: string; category: string; tier: string }[]) =>
    qs.flatMap((q) => (q.text.includes("{month}") ? [0, 1].map((o) => ({ ...q, text: q.text.replace("{month}", monthName(o)) })) : [q]));
  if (type === "long_horizon") return expandMonth(cfg.queries.filter((q) => q.tier === "long")).map((q) => fill(q, null, "181-365 days"));
  if (type === "rotation") {
    const rot = expandMonth(cfg.queries.filter((q) => q.tier === "rotation"));
    // A different slice of cities and queries each day, so all get covered without daily spend.
    return rot.map((q, i) => {
      const city = q.text.includes("{city}") ? cities[(dayOfYear * 3 + i) % cities.length] : null;
      return fill(q, city, "31-180 days");
    }).sort((a, b) => ((a.text.length + dayOfYear) % 7) - ((b.text.length + dayOfYear) % 7));
  }
  // core and manual: the core bank, rotated so a small daily budget still covers it over a few days.
  // Time-sensitive "{month}" queries always go first; the rest rotate.
  const pinned = expandMonth(cfg.queries.filter((q) => q.tier === "core" && q.text.includes("{month}")));
  const core = cfg.queries.filter((q) => q.tier === "core" && !q.text.includes("{month}"));
  const room = Math.max(1, cfg.budgets.maxSearchesPerRun - pinned.length);
  const offset = core.length ? (dayOfYear * room) % core.length : 0;
  return [...pinned.map((q) => fill(q, null, "0-60 days")), ...[...core.slice(offset), ...core.slice(0, offset)].map((q) => fill(q, null, "0-180 days"))];
}

interface Candidate {
  url: string;
  title: string;
  score: number;
}

/** Reads candidate pages (skipping ones already read and unchanged) and saves the events found. */
async function processCandidates(candidates: Candidate[], ctx: RunCtx, run: { extracted: number; errors: string[] }, maxPages: number, sourceForce = false) {
  let read = 0;
  for (const c of candidates.sort((a, b) => b.score - a.score)) {
    if (read >= maxPages) break;
    const canon = canonicalizeUrl(c.url);
    if (!canon) continue;
    const [seen] = await db.select().from(expoPages).where(eq(expoPages.canonicalUrl, canon)).limit(1);
    const fresh = (d: Date | null, days: number) => d && Date.now() - d.getTime() < days * 86_400_000;
    if (!sourceForce && seen && ((["EXTRACTED", "NOT_EVENT", "BLOCKED", "FILTERED"].includes(seen.status) && fresh(seen.fetchedAt, 14)) || (seen.status === "FAILED" && fresh(seen.fetchedAt, 2)))) continue;
    if (!(await claudeAllowed())) {
      ctx.log("AI budget reached — stopping before reading more pages");
      throw new BudgetPaused();
    }
    read++;
    const upsertPage = (values: Partial<typeof expoPages.$inferInsert>) =>
      db.insert(expoPages).values({ canonicalUrl: canon, url: c.url, title: c.title, ...values }).onConflictDoUpdate({ target: expoPages.canonicalUrl, set: values });
    try {
      const page = await fetchPage(c.url);
      if (seen?.contentHash === page.contentHash && seen.status !== "FAILED" && !sourceForce) {
        await upsertPage({ fetchedAt: new Date() });
        continue; // unchanged since last read — nothing to pay for
      }
      const result = await extractEvents(page, ctx.cfg, ctx.addCost);
      run.extracted++;
      let firstEventId: string | null = null;
      for (const ev of result.events) {
        const id = await upsertExtracted(ev, page.finalUrl, ctx);
        firstEventId ??= id;
      }
      await upsertPage({ status: result.events.length ? "EXTRACTED" : "NOT_EVENT", reason: result.page_kind, contentHash: page.contentHash, eventId: firstEventId, fetchedAt: new Date(), extractedAt: new Date() });
      ctx.log(`read ${c.url} → ${result.page_kind}, ${result.events.length} event(s)`);
    } catch (err) {
      if (err instanceof BudgetPaused) throw err;
      const blocked = err instanceof PageBlockedError;
      await upsertPage({ status: blocked ? "BLOCKED" : "FAILED", reason: String((err as Error).message).slice(0, 300), fetchedAt: new Date() });
      if (!blocked) run.errors.push(`${c.url}: ${(err as Error).message}`.slice(0, 300));
      ctx.log(`${blocked ? "skipped (not allowed)" : "failed"}: ${c.url} — ${(err as Error).message}`);
    }
  }
}

class BudgetPaused extends Error {}

export async function startRun(type: RunType, opts: { userId?: string | null; url?: string } = {}): Promise<string> {
  if (running) throw new Error("A discovery run is already in progress — wait for it to finish.");
  const [run] = await db.insert(expoRuns).values({ runType: type, triggeredBy: opts.userId ?? null }).returning();
  running = run.id;
  // Runs in the background; the caller gets the run id to follow. A failure that escapes the run (e.g. the
  // database unreachable while saving its result) is logged, never left unhandled — that would stop the API.
  // Such a run is then marked FAILED here (retried through a short outage), so the scheduler can start it
  // again; closeStaleRuns is the backstop.
  void executeRun(run.id, type, opts)
    .catch(async (err) => {
      const msg = (err as Error).message;
      console.error(`[expo] run ${run.id} failed: ${msg}`);
      for (const wait of [0, 10_000, 30_000, 60_000]) {
        await new Promise((r) => setTimeout(r, wait));
        try {
          await db.update(expoRuns).set({ status: "FAILED", endedAt: new Date(), errors: [msg] }).where(and(eq(expoRuns.id, run.id), eq(expoRuns.status, "RUNNING")));
          return;
        } catch {
          /* database still unreachable: try again */
        }
      }
    })
    .finally(() => {
      running = null;
    });
  return run.id;
}

async function executeRun(runId: string, type: RunType, opts: { url?: string }) {
  const cfg = await getExpoConfig();
  const logLines: string[] = [];
  const state = { extracted: 0, errors: [] as string[], queries: 0, results: 0, candidates: 0, searchCost: 0, aiCost: 0 };
  const ctx: RunCtx = {
    runId,
    cfg,
    addCost: (inr) => (state.aiCost += inr),
    log: (m) => logLines.push(`${new Date().toISOString().slice(11, 19)} ${m}`),
    counts: { newEvents: 0, updated: 0, duplicates: 0 },
    scoringsLeft: cfg.budgets.maxScoringsPerRun,
  };
  let status = "DONE";
  const save = async (final = false) =>
    db
      .update(expoRuns)
      .set({
        status: final ? status : "RUNNING",
        queryCount: state.queries,
        resultsCount: state.results,
        candidatesCount: state.candidates,
        extractedCount: state.extracted,
        newEventsCount: ctx.counts.newEvents,
        updatedCount: ctx.counts.updated,
        duplicatesCount: ctx.counts.duplicates,
        errors: state.errors.slice(0, 50),
        searchCostInr: state.searchCost,
        aiCostInr: state.aiCost,
        log: logLines.slice(-300),
        ...(final ? { endedAt: new Date() } : {}),
      })
      .where(eq(expoRuns.id, runId));
  const heartbeat = setInterval(() => void save().catch(() => {}), 5000);

  try {
    if (["manual", "core", "rotation", "long_horizon"].includes(type)) {
      if (!(await claudeAllowed())) throw new BudgetPaused();
      const left = Math.max(0, cfg.budgets.maxSearchesPerDay - (await searchesToday()));
      // Scheduled runs share the day's allowance; a manual run may use whatever is left.
      const weekly = new Date(Date.now() + 5.5 * 3600_000).getUTCDay() === cfg.schedule.weeklyDayIst;
      const share: Record<string, number> = weekly ? { core: 0.4, long_horizon: 0.3, rotation: 0.3 } : { core: 0.6, rotation: 0.4, long_horizon: 0.3 };
      const cap = type === "manual" ? left : Math.ceil(cfg.budgets.maxSearchesPerDay * (share[type] ?? 1));
      const queries = planQueries(type, cfg).slice(0, Math.min(cfg.budgets.maxSearchesPerRun, left, cap));
      if (!queries.length) ctx.log(`today's search allowance (${cfg.budgets.maxSearchesPerDay}) is used up — searches resume tomorrow`);
      const seen = new Map<string, Candidate>();
      for (const q of queries) {
        if (!(await claudeAllowed())) throw new BudgetPaused();
        let results: SearchResult[] = [];
        let error: string | null = null;
        let cost = 0;
        try {
          results = await webSearch(q.text, cfg, (inr) => (cost += inr));
        } catch (err) {
          error = (err as Error).message.slice(0, 300);
          state.errors.push(`search "${q.text}": ${error}`);
        }
        state.searchCost += cost;
        state.queries++;
        state.results += results.length;
        let fresh = 0;
        for (const r of results) {
          const canon = canonicalizeUrl(r.url);
          const score = candidateScore(r);
          if (!canon || score == null) continue;
          if (!seen.has(canon)) {
            seen.set(canon, { url: r.url, title: r.title, score });
            fresh++;
          }
        }
        await db.insert(expoQueries).values({ runId, queryText: q.text, category: q.category, city: q.city, horizon: q.horizon, provider: "claude-web-search", resultsCount: results.length, newCandidates: fresh, status: error ? "FAILED" : "DONE", error, costInr: cost });
        ctx.log(`searched "${q.text}" → ${results.length} results, ${fresh} new candidates`);
      }
      state.candidates = seen.size;
      await processCandidates([...seen.values()], ctx, state, cfg.budgets.maxPagesPerRun);
    } else if (type === "url") {
      if (!opts.url) throw new Error("No URL given");
      state.candidates = 1;
      await processCandidates([{ url: opts.url, title: "", score: 10 }], ctx, state, 1, true);
    } else if (type === "monitor") {
      const due = await db
        .select()
        .from(expoSources)
        .where(and(eq(expoSources.status, "ACTIVE"), or(isNull(expoSources.lastCheckedAt), lt(expoSources.lastCheckedAt, sql`now() - (${expoSources.cadenceDays} || ' days')::interval`))))
        .orderBy(asc(expoSources.priority));
      const candidates: Candidate[] = [];
      for (const s of due) {
        try {
          const page = await fetchPage(s.url);
          const changed = page.contentHash !== s.lastHash;
          await db.update(expoSources).set({ lastCheckedAt: new Date(), lastSuccessAt: new Date(), lastHash: page.contentHash, lastError: null, status: "ACTIVE" }).where(eq(expoSources.id, s.id));
          if (!changed) {
            ctx.log(`source unchanged: ${s.name}`);
            continue;
          }
          const links = s.method === "page" ? page.links : feedLinks(page.raw);
          const sameSite = domainOf(s.url);
          let added = 0;
          for (const l of links) {
            const score = candidateScore({ url: l.url, title: l.text });
            if (score == null || score < 3) continue;
            // Listing pages link to their own event pages; follow those (and event-like external ones).
            if (domainOf(l.url) !== sameSite && score < 5) continue;
            candidates.push({ url: l.url, title: l.text, score: score + (4 - s.priority) });
            added++;
          }
          if (s.method === "page") candidates.push({ url: s.url, title: s.name, score: 6 });
          ctx.log(`source changed: ${s.name} → ${added} event-like links`);
        } catch (err) {
          const msg = (err as Error).message.slice(0, 300);
          await db.update(expoSources).set({ lastCheckedAt: new Date(), lastError: msg, status: err instanceof PageBlockedError ? "PAUSED" : "ACTIVE" }).where(eq(expoSources.id, s.id));
          state.errors.push(`${s.name}: ${msg}`);
        }
      }
      state.candidates = candidates.length;
      await processCandidates(candidates, ctx, state, cfg.budgets.maxPagesPerRun);
    } else if (type === "reverify") {
      const today = todayIst();
      // Upcoming events with an official page; high-priority/shortlisted ones more often (§5).
      const events = await db
        .select()
        .from(expoEvents)
        .where(and(isNotNull(expoEvents.officialUrl), gte(expoEvents.startDate, today), lte(expoEvents.startDate, addDays(today, 365))))
        .orderBy(desc(expoEvents.overallScore));
      const due = events.filter((e) => {
        const days = e.lastVerifiedAt ? (Date.now() - e.lastVerifiedAt.getTime()) / 86_400_000 : 99;
        const important = (e.overallScore ?? 0) >= cfg.bands.high || !["DISCOVERED", "ANALYZED"].includes(e.pipelineStatus);
        return days >= (important ? 3 : 7);
      });
      state.candidates = due.length;
      await processCandidates(due.map((e) => ({ url: e.officialUrl!, title: e.name, score: e.overallScore ?? 0 })), ctx, state, cfg.budgets.maxPagesPerRun, true);
    } else if (type === "deadline") {
      const r = await deadlineAndUpcomingAlerts(cfg);
      ctx.log(`deadline alerts checked: ${r.deadlines} closing soon, ${r.upcoming} shortlisted events coming up`);
    } else if (type === "rescore") {
      const stale = await db
        .select({ id: expoEvents.id })
        .from(expoEvents)
        .where(and(gte(expoEvents.startDate, todayIst()), or(isNull(expoEvents.lastScoredAt), lt(expoEvents.lastScoredAt, sql`now() - interval '7 days'`))))
        .orderBy(desc(expoEvents.overallScore))
        .limit(cfg.budgets.maxScoringsPerRun);
      for (const e of stale) {
        if (!(await claudeAllowed())) throw new BudgetPaused();
        await scoreAndReport(e.id, ctx, true);
        ctx.counts.updated++;
      }
      ctx.log(`rescored ${stale.length} events`);
    } else if (type === "suggest") {
      if (!(await claudeAllowed())) throw new BudgetPaused();
      const recent = await db.select({ name: expoEvents.name, organizer: expoEvents.organizer, url: expoEvents.officialUrl, city: expoEvents.city, categories: expoEvents.categories, score: expoEvents.overallScore }).from(expoEvents).orderBy(desc(expoEvents.firstDiscoveredAt)).limit(40);
      const pages = await db.select({ url: expoPages.url, title: expoPages.title, status: expoPages.status }).from(expoPages).orderBy(desc(expoPages.firstSeenAt)).limit(60);
      const sources = await db.select({ name: expoSources.name, url: expoSources.url }).from(expoSources);
      const out = await suggest({ recent_events: recent, pages_seen: pages, current_sources: sources, current_queries: cfg.queries.map((q) => q.text) }, cfg, ctx.addCost);
      // Only URLs we've actually seen can be proposed; nothing goes live without approval.
      const seenUrls = new Set([...recent.map((r) => r.url), ...pages.map((p) => p.url)].filter(Boolean).map((u) => domainOf(u)));
      let proposed = 0;
      for (const s of out.sources) {
        if (!seenUrls.has(domainOf(s.url))) continue;
        const r = await db.insert(expoSources).values({ name: s.name, url: s.url, sourceType: s.source_type, status: "PROPOSED", notes: `Suggested: ${s.rationale}` }).onConflictDoNothing().returning();
        proposed += r.length;
      }
      await db.insert(expoAiAnalyses).values({ kind: "suggestions", model: cfg.models.scoring, promptVersion: PROMPT_VERSION, output: { queries: out.queries, proposedSources: proposed } as Record<string, unknown> });
      ctx.log(`suggested ${out.queries.length} queries and ${proposed} sources for approval`);
    }
    if (state.errors.length && status === "DONE") status = "PARTIAL";
  } catch (err) {
    if (err instanceof BudgetPaused) {
      status = "BUDGET_PAUSED";
      ctx.log("stopped: this month's AI budget is reached (see AI budget)");
    } else {
      status = "FAILED";
      state.errors.push((err as Error).message.slice(0, 500));
      ctx.log(`failed: ${(err as Error).message}`);
    }
  } finally {
    clearInterval(heartbeat);
    await save(true);
  }
}

/** Runs left marked RUNNING by a restart are closed, so the next one can start. */
/** Runs still marked RUNNING that this process isn't running: interrupted by a restart, or (olderThanMs) left
 *  behind when their final save failed. */
export async function closeStaleRuns(olderThanMs = 0) {
  await db.update(expoRuns).set({ status: "FAILED", endedAt: new Date(), errors: ["Interrupted by a restart"] }).where(and(eq(expoRuns.status, "RUNNING"), lt(expoRuns.startedAt, new Date(Date.now() - olderThanMs)), inArray(expoRuns.runType, ["manual", "core", "rotation", "long_horizon", "monitor", "url", "reverify", "deadline", "rescore", "suggest"])));
}

export { searchesToday };
