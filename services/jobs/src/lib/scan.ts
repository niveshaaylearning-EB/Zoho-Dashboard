import "server-only";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { Company, JobSource, SourceRunResult } from "@/db/schema";
import { closeMissingCompanyJobs, ingestJobs, jobsMissingMatches, passesRelevanceFilter, type IngestStats } from "@/lib/ingest";
import { analyzeJobs, loadMatchContext } from "@/lib/matching";
import { notify, notifyForJobs, runReminders } from "@/lib/notify";
import { fmtClock } from "@/lib/format";
import { getCategories } from "@/lib/settings";
import { runAdzuna, runJooble, runRss, runSerpApi } from "@/lib/sources/aggregators";
import { companyBoardConfigured, fetchCompanyBoard } from "@/lib/sources/company-boards";
import { runHimalayas, runJobicy, runWeWorkRemotely } from "@/lib/sources/remote-boards";
import { SOURCE_BY_KEY } from "@/lib/sources/registry";
import type { ConnectorContext, ConnectorResult, RawJob, SearchQuery } from "@/lib/sources/types";

const CONNECTORS: Record<string, (ctx: ConnectorContext) => Promise<ConnectorResult>> = {
  adzuna: runAdzuna,
  jooble: runJooble,
  serpapi_google_jobs: runSerpApi,
  rss: runRss,
  himalayas: runHimalayas,
  weworkremotely: runWeWorkRemotely,
  jobicy: runJobicy,
};

/** Boards that list only roles abroad; they run only while international remote jobs are switched on. */
export const INTERNATIONAL_SOURCES = new Set(["himalayas", "weworkremotely", "jobicy"]);

export class ScanInProgressError extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });
}

export function missingEnv(source: Pick<JobSource, "key">): string[] {
  const def = SOURCE_BY_KEY[source.key];
  return (def?.envKeys ?? []).filter((k) => !process.env[k]);
}

async function buildQueries(): Promise<SearchQuery[]> {
  const cats = (await getCategories()).filter((c) => c.enabled);
  const out: SearchQuery[] = [];
  // Interleave categories so a partial rotation still covers every category.
  const max = Math.max(0, ...cats.map((c) => c.titles.length));
  for (let i = 0; i < max; i++) for (const c of cats) if (c.titles[i]) out.push({ title: c.titles[i], categoryKey: c.key });
  return out;
}

/** Start a scan record, refusing if another scan is running (stale runs older than 45 min are ignored). */
async function beginRun(trigger: string) {
  const db = await getDb();
  const running = await db
    .select({ id: schema.scanRuns.id })
    .from(schema.scanRuns)
    .where(and(eq(schema.scanRuns.status, "running"), gte(schema.scanRuns.startedAt, new Date(Date.now() - 45 * 60000))))
    .limit(1);
  if (running.length) throw new ScanInProgressError(`Scan #${running[0].id} is already running.`);
  await db
    .update(schema.scanRuns)
    .set({ status: "failed", error: "Abandoned (server restarted or timed out)", finishedAt: new Date() })
    .where(eq(schema.scanRuns.status, "running"));
  const [run] = await db.insert(schema.scanRuns).values({ trigger }).returning();
  return run;
}

export async function createScanRun(trigger: "manual" | "scheduled" | "cron" | "company") {
  return beginRun(trigger);
}

/**
 * Run a full discovery scan for an existing run record.
 * Steps: fetch every enabled source → normalize → de-duplicate → store → AI/rule matching → notifications.
 */
export async function executeScan(runId: number, opts: { sourceKeys?: string[]; companyIds?: number[] } = {}) {
  const db = await getDb();
  const log: string[] = [];
  const say = (m: string) => {
    log.push(`${fmtClock()} ${m}`);
  };
  const results: SourceRunResult[] = [];
  const totals = { fetched: 0, newIds: [] as number[], updated: 0, duplicates: 0, filtered: 0, closed: 0 };
  const add = (s: IngestStats) => {
    totals.fetched += s.fetched;
    totals.newIds.push(...s.newIds);
    totals.updated += s.updated;
    totals.duplicates += s.duplicates;
    totals.filtered += s.filtered + s.rejected;
  };
  const flush = async (extra: Partial<typeof schema.scanRuns.$inferInsert> = {}) => {
    await db
      .update(schema.scanRuns)
      .set({
        sourcesScanned: results.filter((r) => !r.skipped).length,
        sourcesFailed: results.filter((r) => !r.ok && !r.skipped).length,
        jobsFetched: totals.fetched,
        jobsNew: totals.newIds.length,
        jobsUpdated: totals.updated,
        duplicatesRemoved: totals.duplicates,
        jobsFiltered: totals.filtered,
        jobsClosed: totals.closed,
        sourceResults: results,
        log,
        ...extra,
      })
      .where(eq(schema.scanRuns.id, runId));
  };

  try {
    const ctx = await loadMatchContext();
    const queries = await buildQueries();
    // Explicitly requested sources (e.g. "scan this company now") run even if disabled for scheduled scans.
    const sources = (
      opts.sourceKeys
        ? await db.select().from(schema.jobSources).where(inArray(schema.jobSources.key, opts.sourceKeys))
        : await db.select().from(schema.jobSources).where(eq(schema.jobSources.enabled, true))
    ).filter((s) => s.access !== "manual_only" && s.key !== "manual");
    say(`Starting scan: ${sources.length} automated source(s), ${queries.length} search titles.`);

    for (const src of sources) {
      const started = Date.now();

      if (src.key === "company_boards") {
        const before = results.length;
        await scanCompanies(opts.companyIds, results, add, totals, say, ctx, queries);
        const mine = results.slice(before);
        const skipped = mine.length === 1 && mine[0].skipped === true;
        const failedBoards = mine.filter((r) => !r.ok && !r.skipped).length;
        await db
          .update(schema.jobSources)
          .set({
            lastRunAt: new Date(),
            lastStatus: skipped ? "not_configured" : failedBoards === 0 ? "ok" : failedBoards === mine.length ? "error" : "partial",
            lastError: skipped ? (mine[0].error ?? null) : failedBoards ? `${failedBoards} of ${mine.length} company board(s) failed — see the scan log` : null,
            lastJobsFound: skipped ? null : mine.reduce((n, r) => n + r.fetched, 0),
          })
          .where(eq(schema.jobSources.id, src.id));
        await flush();
        continue;
      }

      const connector = CONNECTORS[src.key];
      if (!connector) continue;
      const missing = missingEnv(src);
      const noFeeds = src.key === "rss" && !((src.config.feeds as string[] | undefined) ?? []).some(Boolean);
      const intlOff = INTERNATIONAL_SOURCES.has(src.key) && !ctx.prefs.internationalRemote;
      if (missing.length || noFeeds || intlOff) {
        const reason = missing.length
          ? `Not configured: set ${missing.join(", ")}`
          : noFeeds
            ? "No feeds configured (add feed URLs on Sources & Scans)"
            : "International remote jobs are switched off (Settings → Preferences)";
        results.push({ key: src.key, name: src.name, ok: false, skipped: true, fetched: 0, error: reason, durationMs: 0 });
        await db
          .update(schema.jobSources)
          .set({ lastRunAt: new Date(), lastStatus: intlOff ? "skipped" : "not_configured", lastError: reason })
          .where(eq(schema.jobSources.id, src.id));
        say(`${src.name}: skipped (${intlOff ? "international remote jobs switched off" : "not configured"}).`);
        continue;
      }
      try {
        const res = await withTimeout(connector({ queries, config: src.config, log: say }), Number(process.env.SOURCE_TIMEOUT_MS ?? 180000), src.name);
        const stats = await ingestJobs(res.jobs, src.key, src.name, { ctx });
        add(stats);
        results.push({ key: src.key, name: src.name, ok: true, fetched: res.jobs.length, durationMs: Date.now() - started, warnings: res.warnings?.slice(0, 10) });
        await db
          .update(schema.jobSources)
          .set({
            lastRunAt: new Date(),
            lastStatus: res.warnings?.length ? "partial" : "ok",
            lastError: res.warnings?.[0] ?? null,
            lastJobsFound: res.jobs.length,
            config: { ...src.config, ...(res.nextConfig ?? {}) },
          })
          .where(eq(schema.jobSources.id, src.id));
        say(`${src.name}: ${res.jobs.length} fetched, ${stats.newIds.length} new, ${stats.duplicates} duplicates, ${stats.filtered + stats.rejected} filtered.`);
      } catch (err) {
        const msg = (err as Error).message;
        results.push({ key: src.key, name: src.name, ok: false, fetched: 0, error: msg, durationMs: Date.now() - started });
        await db.update(schema.jobSources).set({ lastRunAt: new Date(), lastStatus: "error", lastError: msg }).where(eq(schema.jobSources.id, src.id));
        say(`${src.name}: FAILED — ${msg}`);
      }
      await flush();
    }

    // Match new jobs, plus any older jobs that never got a score.
    const toAnalyze = Array.from(new Set([...totals.newIds, ...(await jobsMissingMatches(200))]));
    say(`Analysing ${toAnalyze.length} job(s)…`);
    const analysis = await analyzeJobs(toAnalyze);
    if (analysis.aiErrors.length) say(`AI issues: ${analysis.aiErrors.join(" | ")}`);
    say(`Analysis: ${analysis.analyzedAi} by AI, ${analysis.analyzedRules} by rules, ${analysis.aiFailures} AI failure(s).`);

    const notified = await notifyForJobs(totals.newIds, { digestKey: `scan:${runId}:alerts` });
    const reminders = await runReminders();
    say(`Notifications: ${notified} job alert(s), ${reminders} reminder(s).`);

    const failed = results.filter((r) => !r.ok && !r.skipped).length;
    const ran = results.filter((r) => !r.skipped).length;
    const status = ran > 0 && failed === ran ? "failed" : failed > 0 ? "partial" : "completed";
    await flush({
      status,
      finishedAt: new Date(),
      jobsAnalyzed: analysis.analyzedAi + analysis.analyzedRules,
      aiFailures: analysis.aiFailures,
      error: status === "failed" ? "All sources failed" : null,
    });
    if (status !== "completed") {
      await notify({
        type: "scan",
        title: status === "failed" ? "Job scan failed" : `Job scan finished with ${failed} failed source(s)`,
        body: results
          .filter((r) => !r.ok && !r.skipped)
          .map((r) => `${r.name}: ${r.error}`)
          .join("\n")
          .slice(0, 800),
        href: "/sources",
        dedupeKey: `scan:${runId}`,
      });
    }
    return { runId, status };
  } catch (err) {
    say(`Scan aborted: ${(err as Error).message}`);
    await flush({ status: "failed", finishedAt: new Date(), error: (err as Error).message });
    throw err;
  }
}

/** A few of the target titles for boards that are searched rather than read in full; rotates every 4 hours. */
function keywordSlice(queries: SearchQuery[], n = 4): string[] {
  const titles = Array.from(new Set(queries.map((q) => q.title)));
  if (!titles.length) return [];
  const start = (Math.floor(Date.now() / (4 * 3600 * 1000)) * n) % titles.length;
  return Array.from({ length: Math.min(n, titles.length) }, (_, i) => titles[(start + i) % titles.length]);
}

async function scanCompanies(
  companyIds: number[] | undefined,
  results: SourceRunResult[],
  add: (s: IngestStats) => void,
  totals: { closed: number },
  say: (m: string) => void,
  ctx: Awaited<ReturnType<typeof loadMatchContext>>,
  queries: SearchQuery[],
) {
  const db = await getDb();
  let list: Company[] = await db
    .select()
    .from(schema.companies)
    .where(companyIds?.length ? inArray(schema.companies.id, companyIds) : eq(schema.companies.isMonitored, true));
  list = list.filter(companyBoardConfigured);
  if (!list.length) {
    results.push({
      key: "company_boards",
      name: "Company career pages",
      ok: false,
      skipped: true,
      fetched: 0,
      error: "No monitored companies with a careers source configured (Companies → edit → Careers source).",
      durationMs: 0,
    });
    say("Company career pages: skipped (no monitored company has a careers source).");
    return;
  }
  const keywords = keywordSlice(queries);
  for (const c of list) {
    const started = Date.now();
    try {
      const knownUrls = new Set(
        (await db.select({ url: schema.jobs.sourceUrl }).from(schema.jobs).where(eq(schema.jobs.companyId, c.id))).map((r) => r.url),
      );
      const timeoutMs = c.atsType === "oracle" ? 240000 : 90000;
      // Full-ad downloads stop with time to spare (one request can take 20 s), so a slow site never loses the whole board.
      const detailDeadline = Date.now() + Math.max(timeoutMs / 2, timeoutMs - 25000);
      const sourceName = `${c.name} careers`;
      // A role this scan will store gets its full ad first, so none is stored with only its listing.
      const wouldKeep = (listing: RawJob) => passesRelevanceFilter(listing, "company_boards", sourceName, ctx);
      const board = await withTimeout(fetchCompanyBoard(c, { keywords, knownUrls, detailDeadline, wouldKeep }), timeoutMs, c.name);
      const raw = board.jobs;
      const stats = await ingestJobs(raw, "company_boards", sourceName, { ctx });
      add(stats);
      // A board that returned its complete list of open roles shows which ones have closed.
      if (board.complete) totals.closed += await closeMissingCompanyJobs(c.id, raw.map((r) => r.sourceUrl));
      results.push({ key: `company:${c.id}`, name: `${c.name} (${c.atsType})`, ok: true, fetched: raw.length, durationMs: Date.now() - started });
      await db.update(schema.companies).set({ lastMonitoredAt: new Date(), lastMonitorStatus: `ok: ${raw.length} postings` }).where(eq(schema.companies.id, c.id));
      const later = board.deferred ? ` ${board.deferred} more new role(s) will be read on the next scan (each scan downloads a limited number of full ads).` : "";
      say(`${c.name}: ${raw.length} postings, ${stats.newIds.length} new relevant.${later}`);
    } catch (err) {
      const msg = (err as Error).message;
      results.push({ key: `company:${c.id}`, name: `${c.name} (${c.atsType})`, ok: false, fetched: 0, error: msg, durationMs: Date.now() - started });
      await db.update(schema.companies).set({ lastMonitoredAt: new Date(), lastMonitorStatus: `error: ${msg.slice(0, 300)}` }).where(eq(schema.companies.id, c.id));
      say(`${c.name}: FAILED — ${msg}`);
    }
  }
}

export async function latestRuns(limit = 20) {
  const db = await getDb();
  return db.select().from(schema.scanRuns).orderBy(desc(schema.scanRuns.startedAt)).limit(limit);
}
