import Link from "next/link";
import { asc, desc, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { applicationsPerWeek, distribution } from "@/lib/queries";
import { APPLICATION_STAGES, STAGE_ORDER } from "@/lib/defaults-data";
import { ago } from "@/lib/format";
import { cn } from "@/lib/utils";
import { PageHeader, StatTile } from "@/components/stat-tile";
import { ChartCard, OrderedColumns, RankedBars, TimeColumns } from "@/components/charts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata = { title: "Analytics" };

const SCORE_ORDER = ["Low (<50)", "Moderate (50–69)", "Good (70–84)", "Excellent (85+)"];

export default async function AnalyticsPage() {
  const db = await getDb();
  const j = schema.jobs;
  const m = schema.jobMatches;
  const a = schema.applications;

  const [scoreDist, categoryDist, apps, events, sourcePerf, runs, categories, weeks] = await Promise.all([
    distribution("score"),
    distribution("category"),
    db.select({ id: a.id, stage: a.stage, appliedAt: a.appliedAt, jobId: a.jobId, score: m.score }).from(a).leftJoin(m, eq(m.jobId, a.jobId)),
    db.select({ app: schema.applicationEvents.applicationId, to: schema.applicationEvents.toStage, at: schema.applicationEvents.createdAt }).from(schema.applicationEvents).orderBy(asc(schema.applicationEvents.createdAt)),
    db
      .select({
        key: j.sourceKey,
        name: sql<string>`min(${j.sourceName})`,
        total: sql<number>`count(*)::int`,
        open: sql<number>`count(*) filter (where ${j.status} = 'open')::int`,
        avgScore: sql<number | null>`round(avg(${m.score}))::int`,
        strong: sql<number>`count(*) filter (where ${m.score} >= 70)::int`,
        withSalary: sql<number>`count(*) filter (where ${j.salaryType} = 'advertised')::int`,
        applied: sql<number>`count(*) filter (where ${j.userStatus} = 'applied')::int`,
        last: sql<string>`max(${j.discoveredAt})`,
      })
      .from(j)
      .leftJoin(m, eq(m.jobId, j.id))
      .groupBy(j.sourceKey)
      .orderBy(sql`count(*) filter (where ${m.score} >= 70) desc`, sql`count(*) desc`),
    db.select().from(schema.scanRuns).orderBy(desc(schema.scanRuns.startedAt)).limit(20),
    db.select({ key: schema.searchCategories.key, name: schema.searchCategories.name }).from(schema.searchCategories),
    applicationsPerWeek(12),
  ]);

  // Application outcomes, from the furthest stage each application has reached.
  const furthest = new Map<number, number>();
  const firstResponse = new Map<number, Date>();
  const bump = (id: number, stage: string) => {
    if (stage === "rejected" || stage === "on_hold") return;
    furthest.set(id, Math.max(furthest.get(id) ?? 0, STAGE_ORDER[stage] ?? 0));
  };
  for (const x of apps) {
    bump(x.id, x.stage);
    if (x.appliedAt) bump(x.id, "applied");
  }
  for (const e of events) {
    bump(e.app, e.to);
    if ((STAGE_ORDER[e.to] ?? 0) > STAGE_ORDER.applied || e.to === "rejected") if (!firstResponse.has(e.app)) firstResponse.set(e.app, e.at);
  }
  const submitted = apps.filter((x) => (furthest.get(x.id) ?? 0) >= STAGE_ORDER.applied);
  const responded = submitted.filter((x) => (furthest.get(x.id) ?? 0) >= STAGE_ORDER.recruiter_contacted || x.stage === "rejected");
  const interviewed = submitted.filter((x) => (furthest.get(x.id) ?? 0) >= STAGE_ORDER.first_interview);
  const offers = submitted.filter((x) => (furthest.get(x.id) ?? 0) >= STAGE_ORDER.offer);
  const rate = (n: number) => (submitted.length ? `${Math.round((n / submitted.length) * 100)}%` : "—");
  const scored = submitted.filter((x) => x.score != null);
  const avgApplied = scored.length ? Math.round(scored.reduce((s, x) => s + (x.score ?? 0), 0) / scored.length) : null;
  const responseDays = submitted
    .map((x) => (x.appliedAt && firstResponse.get(x.id) ? (firstResponse.get(x.id)!.getTime() - x.appliedAt.getTime()) / 86400000 : null))
    .filter((d): d is number => d != null && d >= 0)
    .sort((p, q) => p - q);
  const medianDays = responseDays.length ? responseDays[Math.floor(responseDays.length / 2)] : null;

  const catName = (k: string) => categories.find((c) => c.key === k)?.name ?? (k === "uncategorised" ? "Uncategorised" : k);
  const scoreData = SCORE_ORDER.map((label) => ({ label, value: scoreDist.find((r) => r.key === label)?.count ?? 0 }));
  const notScored = scoreDist.find((r) => r.key === "Not scored")?.count ?? 0;
  const stageData = APPLICATION_STAGES.map((s) => ({ label: s.label.replace("Technical/Managerial", "Managerial"), value: apps.filter((x) => x.stage === s.key).length }));
  // Company-board jobs carry a per-company source name; show them under one label.
  const perfRows = sourcePerf.map((s) => ({ ...s, name: s.key === "company_boards" ? "Company career pages" : s.name }));

  return (
    <div className="space-y-6">
      <PageHeader title="Analytics" description="How the search is going: match quality, which sources pay off, and how applications convert." />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatTile label="Applications submitted" value={submitted.length} />
        <StatTile label="Response rate" value={rate(responded.length)} sub="recruiter contact, screening, interview, offer or rejection" />
        <StatTile label="Interview rate" value={rate(interviewed.length)} sub={`${interviewed.length} reached an interview`} />
        <StatTile label="Offer rate" value={rate(offers.length)} sub={`${offers.length} offer(s)`} />
        <StatTile label="Avg match of applied jobs" value={avgApplied ?? "—"} sub={avgApplied != null ? `${scored.length} scored application(s)` : "no scored applications yet"} />
        <StatTile label="Median days to first response" value={medianDays != null ? medianDays.toFixed(1) : "—"} sub={responseDays.length ? `from ${responseDays.length} response(s)` : "tracked from stage changes"} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard title="Match score distribution" description={`Open jobs by match label${notScored ? ` · ${notScored} not yet scored` : ""}`} data={scoreData}>
          <OrderedColumns data={scoreData} />
        </ChartCard>
        <ChartCard title="Applications submitted per week" description="Last 12 weeks, by applied date" data={weeks} valueLabel="Applications" empty="No applications in the last 12 weeks.">
          <TimeColumns data={weeks} unit="applications" />
        </ChartCard>
        <ChartCard title="Applications by current stage" data={stageData} valueLabel="Applications" empty="No applications tracked yet.">
          <OrderedColumns data={stageData} unit="applications" muted={["Rejected", "On Hold"]} />
        </ChartCard>
        <ChartCard title="Open jobs by role category" data={categoryDist.map((r) => ({ label: catName(r.key), value: r.count }))}>
          <RankedBars data={categoryDist.map((r) => ({ label: catName(r.key), value: r.count }))} muted={["Uncategorised"]} />
        </ChartCard>
      </div>

      <Card size="sm">
        <CardHeader>
          <CardTitle className="text-sm">Source performance</CardTitle>
          <CardDescription className="text-xs">All jobs ever stored from each source (after relevance filtering), ranked by strong matches.</CardDescription>
        </CardHeader>
        <CardContent>
          {perfRows.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="py-1.5 pr-3 font-medium">Source</th>
                    <th className="py-1.5 pr-3 text-right font-medium">Jobs stored</th>
                    <th className="py-1.5 pr-3 text-right font-medium">Open</th>
                    <th className="py-1.5 pr-3 text-right font-medium">Strong matches</th>
                    <th className="py-1.5 pr-3 text-right font-medium">Avg score</th>
                    <th className="py-1.5 pr-3 text-right font-medium">Advertised salary</th>
                    <th className="py-1.5 pr-3 text-right font-medium">Applied</th>
                    <th className="py-1.5 font-medium">Last new job</th>
                  </tr>
                </thead>
                <tbody className="divide-y tabular">
                  {perfRows.map((s) => (
                    <tr key={s.key}>
                      <td className="py-1.5 pr-3">
                        <Link href={`/jobs?source=${encodeURIComponent(s.key)}&status=all`} className="hover:underline">
                          {s.name}
                        </Link>
                      </td>
                      <td className="py-1.5 pr-3 text-right">{s.total}</td>
                      <td className="py-1.5 pr-3 text-right">{s.open}</td>
                      <td className="py-1.5 pr-3 text-right font-medium">{s.strong}</td>
                      <td className="py-1.5 pr-3 text-right">{s.avgScore ?? "—"}</td>
                      <td className="py-1.5 pr-3 text-right">{s.total ? `${Math.round((s.withSalary / s.total) * 100)}%` : "—"}</td>
                      <td className="py-1.5 pr-3 text-right">{s.applied}</td>
                      <td className="py-1.5 text-xs text-muted-foreground">{ago(s.last)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No jobs stored yet.</p>
          )}
        </CardContent>
      </Card>

      <Card size="sm">
        <CardHeader>
          <CardTitle className="text-sm">Scan history</CardTitle>
          <CardDescription className="text-xs">
            Last 20 scans. Per-source details and logs are on <Link href="/sources" className="underline">Sources &amp; Scans</Link>.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {runs.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="text-left text-muted-foreground">
                  <tr>
                    {["Started", "Trigger", "Status", "Sources", "Failed", "Fetched", "New", "Duplicates", "Filtered", "Analysed", "Closed", "Duration"].map((h) => (
                      <th key={h} className="py-1.5 pr-3 font-medium whitespace-nowrap">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y tabular">
                  {runs.map((r) => (
                    <tr key={r.id}>
                      <td className="py-1.5 pr-3 whitespace-nowrap">{r.startedAt.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" })}</td>
                      <td className="py-1.5 pr-3">{r.trigger}</td>
                      <td className={cn("py-1.5 pr-3", r.status === "failed" && "text-destructive", r.status === "partial" && "text-amber-600 dark:text-amber-400")}>{r.status}</td>
                      <td className="py-1.5 pr-3">{r.sourcesScanned}</td>
                      <td className="py-1.5 pr-3">{r.sourcesFailed}</td>
                      <td className="py-1.5 pr-3">{r.jobsFetched}</td>
                      <td className="py-1.5 pr-3 font-medium">{r.jobsNew}</td>
                      <td className="py-1.5 pr-3">{r.duplicatesRemoved}</td>
                      <td className="py-1.5 pr-3">{r.jobsFiltered}</td>
                      <td className="py-1.5 pr-3">{r.jobsAnalyzed}</td>
                      <td className="py-1.5 pr-3">{r.jobsClosed}</td>
                      <td className="py-1.5 pr-3">{r.finishedAt ? `${Math.max(1, Math.round((r.finishedAt.getTime() - r.startedAt.getTime()) / 1000))}s` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No scans have run yet.</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
