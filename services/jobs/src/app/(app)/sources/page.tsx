import Link from "next/link";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { CircleAlert, CircleCheck, Clock } from "lucide-react";
import { getDb, schema } from "@/db";
import { latestRuns, missingEnv } from "@/lib/scan";
import { internalSchedulerWanted, nextScanTime, schedulerState } from "@/lib/scheduler";
import { getPrefs } from "@/lib/settings";
import { SOURCE_BY_KEY } from "@/lib/sources/registry";
import { ago, fmtDateTime, hoursSince } from "@/lib/format";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/stat-tile";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ScanButton } from "@/components/shell/scan-button";
import { SourceCard, type SourceView } from "@/components/sources/source-card";
import { ManualImport } from "@/components/sources/manual-import";

export const metadata = { title: "Sources & Scans" };

export default async function SourcesPage() {
  const db = await getDb();
  const [sources, runs, prefs, [lastCron], [{ monitored }]] = await Promise.all([
    db.select().from(schema.jobSources).orderBy(asc(schema.jobSources.id)),
    latestRuns(20),
    getPrefs(),
    db.select().from(schema.scanRuns).where(eq(schema.scanRuns.trigger, "cron")).orderBy(desc(schema.scanRuns.startedAt)).limit(1),
    // Same rule as companyBoardConfigured(): a careers page needs its URL, an ATS board needs its id.
    db
      .select({ monitored: sql<number>`count(*)::int` })
      .from(schema.companies)
      .where(
        and(
          eq(schema.companies.isMonitored, true),
          sql`((${schema.companies.atsType} = 'careerpage' and ${schema.companies.careersUrl} is not null) or (${schema.companies.atsType} <> 'careerpage' and ${schema.companies.atsSlug} is not null))`,
        ),
      ),
  ]);
  const view = (s: (typeof sources)[number]): SourceView => ({
    key: s.key,
    name: s.name,
    kind: s.kind,
    access: s.access,
    enabled: s.enabled,
    config: s.config,
    website: s.website,
    notes: s.notes,
    lastRunAt: s.lastRunAt?.toISOString() ?? null,
    lastStatus: s.lastStatus,
    lastError: s.lastError,
    lastJobsFound: s.lastJobsFound,
    missingEnv: missingEnv(s),
    envKeys: SOURCE_BY_KEY[s.key]?.envKeys ?? [],
  });
  const automated = sources.filter((s) => s.access !== "manual_only" && s.key !== "manual");
  const manualOnly = sources.filter((s) => s.access === "manual_only");
  const activeAutomated = automated.filter((s) => s.enabled && missingEnv(s).length === 0 && (s.key !== "company_boards" || monitored > 0) && (s.key !== "rss" || ((s.config.feeds as string[]) ?? []).length > 0));

  const internal = internalSchedulerWanted();
  const next = prefs.schedulerEnabled ? nextScanTime(prefs.scanTimes, prefs.timezone) : null;
  const cronReady = Boolean(process.env.CRON_SECRET && process.env.CRON_SECRET.length >= 16);
  const last = runs[0];
  const lastDone = runs.find((r) => r.status !== "running");

  let schedText: React.ReactNode;
  let schedOk = false;
  if (!prefs.schedulerEnabled) schedText = "Scheduled scans are turned off in Settings → Schedule. Only manual scans run.";
  else if (internal && schedulerState.started) {
    schedOk = true;
    schedText = (
      <>
        Built-in scheduler is running in this server process (checks every minute
        {schedulerState.lastTick ? `, last check ${ago(schedulerState.lastTick)}` : ""}). It runs only while the app server is running; a slot missed while the computer was off or asleep runs once if the server is back within 2 hours.
      </>
    );
  } else if (internal) schedText = "Built-in scheduler has not started in this process yet. Restart the server (npm run start) — it starts automatically on boot.";
  else {
    // An external trigger can't be observed directly; only a recent cron-triggered run proves it works.
    schedOk = cronReady && Boolean(lastCron && hoursSince(lastCron.startedAt) < 26);
    schedText = (
      <>
        {process.env.VERCEL ? (
          <>
            Vercel Cron calls <code className="rounded bg-muted px-1">/api/cron/scan</code> at the times in <code className="rounded bg-muted px-1">vercel.json</code> (02:30, 07:30 and 13:30 UTC = 08:00, 13:00 and 19:00 IST; on the Hobby plan a call can arrive up to 59 minutes late). Changing scan times in Settings does not change these.
          </>
        ) : (
          <>
            This deployment relies on an external trigger: call <code className="rounded bg-muted px-1">GET /api/cron/scan</code> with header <code className="rounded bg-muted px-1">Authorization: Bearer $CRON_SECRET</code> at each scan time.
          </>
        )}
        {!cronReady && <span className="text-destructive"> CRON_SECRET is not set (min 16 characters), so the endpoint rejects every call.</span>}{" "}
        {lastCron ? `Last cron-triggered scan ${ago(lastCron.startedAt)}.` : "No cron-triggered scan has been recorded yet."} See README → Scheduling.
      </>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Sources & Scans" description="Where jobs come from, how they are accessed, and what each scan did." actions={<ScanButton />} />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card size="sm">
          <CardHeader>
            <CardTitle className="text-sm">Automation</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex items-start gap-2">
              {schedOk ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-[var(--success-ink)]" /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" />}
              <p className="text-xs">{schedText}</p>
            </div>
            <div className="flex items-start gap-2 text-xs">
              <Clock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div>
                Scan times: {prefs.scanTimes.length ? prefs.scanTimes.join(", ") : "none"} ({prefs.timezone}) ·{" "}
                {next ? <>next scan {fmtDateTime(next)}</> : "no upcoming scan"} ·{" "}
                <Link href="/settings?tab=schedule" className="underline">
                  change
                </Link>
              </div>
            </div>
            {schedulerState.lastError && <p className="text-xs text-destructive">Scheduler error: {schedulerState.lastError}</p>}
            <p className="text-xs text-muted-foreground">
              {activeAutomated.length} of {automated.length} automated sources are active.{" "}
              {activeAutomated.length === 0 && "Scans will find nothing until at least one is configured — add an API key, monitor a company with a careers source, or add an RSS feed."}
            </p>
          </CardContent>
        </Card>

        <Card size="sm">
          <CardHeader>
            <CardTitle className="text-sm">Last scan</CardTitle>
            {last && (
              <CardDescription className="text-xs">
                {fmtDateTime(last.startedAt)} · {last.trigger} · <span className={cn(last.status === "failed" && "text-destructive")}>{last.status}</span>
              </CardDescription>
            )}
          </CardHeader>
          <CardContent>
            {lastDone ? (
              <dl className="grid grid-cols-3 gap-x-4 gap-y-2 text-xs sm:grid-cols-6">
                {[
                  ["Sources scanned", lastDone.sourcesScanned],
                  ["Jobs found", lastDone.jobsFetched],
                  ["New jobs", lastDone.jobsNew],
                  ["Duplicates removed", lastDone.duplicatesRemoved],
                  ["Jobs analysed", lastDone.jobsAnalyzed],
                  ["Failed sources", lastDone.sourcesFailed],
                ].map(([k, v]) => (
                  <div key={k as string}>
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className={cn("text-lg font-semibold tabular", k === "Failed sources" && Number(v) > 0 && "text-destructive")}>{v}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="text-xs text-muted-foreground">No scan has completed yet. Press “Scan Jobs Now”.</p>
            )}
            {lastDone && lastDone.sourceResults.some((r) => !r.ok && !r.skipped) && (
              <ul className="mt-2 space-y-0.5 text-xs text-destructive">
                {lastDone.sourceResults
                  .filter((r) => !r.ok && !r.skipped)
                  .map((r) => (
                    <li key={r.key}>
                      {r.name}: {r.error}
                    </li>
                  ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <section className="space-y-3">
        <h2 className="text-sm font-medium">Automated sources</h2>
        <div className="grid gap-4 lg:grid-cols-2">
          {automated.map((s) => (
            <SourceCard key={s.key} s={view(s)} monitoredCount={monitored} />
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <div>
          <h2 className="text-sm font-medium">Portals without permitted automated access</h2>
          <p className="text-xs text-muted-foreground">
            These sites don&apos;t offer a public job-search API and restrict automated access, so this app never scrapes them or works around logins and CAPTCHAs. Import their postings by link below; many also appear through Google Jobs (SerpApi).
          </p>
        </div>
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <tbody className="divide-y">
              {manualOnly.map((s) => (
                <tr key={s.key}>
                  <td className="px-3 py-2 font-medium whitespace-nowrap">
                    {s.website ? (
                      <a href={s.website} target="_blank" rel="noopener noreferrer" className="hover:underline">
                        {s.name}
                      </a>
                    ) : (
                      s.name
                    )}
                  </td>
                  <td className="px-3 py-2 text-xs text-muted-foreground">{s.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section id="manual" className="scroll-mt-20 space-y-3">
        <h2 className="text-sm font-medium">Add jobs yourself</h2>
        <ManualImport />
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-medium">Scan history</h2>
        {runs.length ? (
          <div className="divide-y rounded-lg border">
            {runs.map((r) => (
              <details key={r.id} className="group p-3 text-xs">
                <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-medium">{fmtDateTime(r.startedAt)}</span>
                  <span className="text-muted-foreground">{r.trigger}</span>
                  <span className={cn(r.status === "failed" && "text-destructive", r.status === "partial" && "text-amber-600 dark:text-amber-400", r.status === "completed" && "text-[var(--success-ink)]")}>{r.status}</span>
                  <span className="text-muted-foreground tabular">
                    {r.sourcesScanned} sources · {r.jobsFetched} found · {r.jobsNew} new · {r.duplicatesRemoved} duplicates · {r.jobsFiltered} filtered · {r.jobsAnalyzed} analysed
                    {r.aiFailures ? ` · ${r.aiFailures} AI failures` : ""}
                    {r.jobsClosed ? ` · ${r.jobsClosed} closed` : ""}
                    {r.sourcesFailed ? ` · ${r.sourcesFailed} failed` : ""}
                  </span>
                  <span className="ml-auto text-muted-foreground group-open:hidden">details ▸</span>
                </summary>
                <div className="mt-2 space-y-2">
                  {r.sourceResults.length > 0 && (
                    <table className="w-full">
                      <tbody className="divide-y">
                        {r.sourceResults.map((x) => (
                          <tr key={x.key}>
                            <td className="py-1 pr-3">{x.name}</td>
                            <td className={cn("py-1 pr-3", !x.ok && !x.skipped && "text-destructive")}>{x.skipped ? "skipped" : x.ok ? "ok" : "failed"}</td>
                            <td className="py-1 pr-3 tabular">{x.fetched} read</td>
                            <td className="py-1 pr-3 tabular">{(x.durationMs / 1000).toFixed(1)}s</td>
                            <td className="py-1 text-muted-foreground">{x.error ?? x.warnings?.join("; ") ?? ""}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  {r.error && <p className="text-destructive">{r.error}</p>}
                  {r.log.length > 0 && <pre className="max-h-64 overflow-auto rounded bg-muted p-2 font-mono text-[11px] whitespace-pre-wrap">{r.log.join("\n")}</pre>}
                </div>
              </details>
            ))}
          </div>
        ) : (
          <p className="rounded-lg border border-dashed py-8 text-center text-sm text-muted-foreground">No scans yet.</p>
        )}
      </section>
    </div>
  );
}
