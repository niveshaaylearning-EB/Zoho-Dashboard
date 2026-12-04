import Link from "next/link";
import { AlertTriangle, ArrowRight, Bot, Clock } from "lucide-react";
import { PageHeader, StatTile } from "@/components/stat-tile";
import { ChartCard, Funnel, OrderedColumns, RankedBars, TimeColumns } from "@/components/charts";
import { JobTable } from "@/components/jobs/job-table";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { applicationFunnel, dashboardKpis, distribution, jobsPerDay, recentOpportunities } from "@/lib/queries";
import { latestRuns } from "@/lib/scan";
import { getPrefs } from "@/lib/settings";
import { nextScanTime, internalSchedulerWanted } from "@/lib/scheduler";
import { aiConfigured } from "@/lib/ai/client";
import { SALARY_BANDS } from "@/lib/parse/salary";
import { ago, fmtDate, WORK_MODE_LABEL } from "@/lib/format";

export const metadata = { title: "Overview" };

const EXP_ORDER = ["0–2 yrs", "3–5 yrs", "6–8 yrs", "9–12 yrs", "13+ yrs", "Not stated"];

export default async function OverviewPage() {
  const [kpi, perDay, salary, location, industry, mode, experience, funnel, recent, runs, prefs] = await Promise.all([
    dashboardKpis(),
    jobsPerDay(30),
    distribution("salary"),
    distribution("location"),
    distribution("industry"),
    distribution("mode"),
    distribution("experience"),
    applicationFunnel(),
    recentOpportunities(10),
    latestRuns(1),
    getPrefs(),
  ]);
  const last = runs[0];
  const next = prefs.schedulerEnabled ? nextScanTime(prefs.scanTimes, prefs.timezone) : null;
  const salaryData = [
    ...SALARY_BANDS.map((b) => ({ label: b.label.replace(" LPA", ""), value: salary.find((s) => s.key === b.key)?.count ?? 0 })),
    { label: "Undisclosed", value: salary.find((s) => s.key === "undisclosed")?.count ?? 0 },
  ];
  const top = (rows: { key: string; count: number }[], n = 8) => {
    const head = rows.slice(0, n).map((r) => ({ label: r.key, value: r.count }));
    const rest = rows.slice(n).reduce((a, r) => a + r.count, 0);
    return rest ? [...head, { label: "Other", value: rest }] : head;
  };
  const expData = EXP_ORDER.map((k) => ({ label: k, value: experience.find((e) => e.key === k)?.count ?? 0 }));
  const funnelData = funnel.slice(1).map((f) => ({ label: f.stage, value: f.count }));

  return (
    <>
      <PageHeader
        title="Overview"
        description={
          <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-1">
              <Clock className="size-3.5" />
              Last scan: {last ? `${ago(last.startedAt)} (${last.status})` : "never"}
            </span>
            <span>
              Next scheduled:{" "}
              {next ? fmtDate(next, true) : prefs.schedulerEnabled ? "—" : "scheduler off"}
              {!internalSchedulerWanted() && prefs.schedulerEnabled && " (needs external cron — see Sources)"}
            </span>
            {!aiConfigured() && (
              <span className="inline-flex items-center gap-1">
                <Bot className="size-3.5" /> AI not configured — rule-based scores only
              </span>
            )}
          </span>
        }
      />

      {last && last.status !== "completed" && last.status !== "running" && (
        <Link href="/sources" className="mb-4 flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-sm">
          <AlertTriangle className="size-4 text-amber-600" />
          <span>
            The last scan {last.status === "failed" ? "failed" : `finished with ${last.sourcesFailed} failed source(s)`}. View details
          </span>
          <ArrowRight className="ml-auto size-4" />
        </Link>
      )}

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-9">
        <StatTile label="Total jobs discovered" value={kpi.total} href="/jobs?status=all&view=all" />
        <StatTile label="New today" value={kpi.today} href="/jobs?posted=0&sort=newest" sub="discovered today (IST)" />
        <StatTile label="Added this week" value={kpi.week} href="/jobs?posted=7&sort=newest" />
        <StatTile label="High-match (70%+)" value={kpi.highMatch} sub={`${kpi.excellent} excellent (85%+)`} href="/recommended" />
        <StatTile label="Above ₹10 LPA" value={kpi.above10} href="/jobs?minLpa=10&sort=salary" sub="advertised or estimated" />
        <StatTile label="Remote" value={kpi.remote} href="/jobs?mode=remote" />
        <StatTile label="Applications submitted" value={kpi.submitted} href="/tracker" />
        <StatTile label="Interviews scheduled" value={kpi.interviews} href="/tracker?view=calendar" sub="upcoming" />
        <StatTile label="Offers received" value={kpi.offers} href="/tracker" />
      </section>

      <section className="mt-4 grid gap-3 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <ChartCard title="Jobs discovered — last 30 days" description="By discovery date (IST)" data={perDay.map((d) => ({ label: d.day, value: d.count }))}>
            <TimeColumns data={perDay.map((d) => ({ label: d.day, value: d.count }))} />
          </ChartCard>
        </div>
        <ChartCard title="Application funnel" description="Furthest stage each application reached (step conversion in brackets)" data={funnelData} valueLabel="Applications" empty="No applications tracked yet.">
          <Funnel data={funnelData} />
        </ChartCard>
      </section>

      <section className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        <ChartCard title="Jobs by salary range" description="Top of the CTC range, open jobs" data={salaryData}>
          <OrderedColumns data={salaryData} muted={["Undisclosed"]} />
        </ChartCard>
        <ChartCard title="Jobs by location" description="Open jobs; remote shown separately" data={top(location)}>
          <RankedBars data={top(location)} muted={["Unspecified", "Other"]} />
        </ChartCard>
        <ChartCard title="Jobs by industry" description="From the posting or the employer's profile" data={top(industry)}>
          <RankedBars data={top(industry)} muted={["Unclassified", "Other"]} />
        </ChartCard>
        <ChartCard title="Jobs by work mode" data={mode.map((m) => ({ label: WORK_MODE_LABEL[m.key] ?? m.key, value: m.count }))}>
          <RankedBars data={mode.map((m) => ({ label: WORK_MODE_LABEL[m.key] ?? m.key, value: m.count }))} muted={["Not stated"]} />
        </ChartCard>
        <ChartCard title="Jobs by experience required" description="Minimum years asked for" data={expData}>
          <OrderedColumns data={expData} muted={["Not stated"]} />
        </ChartCard>
        <Card size="sm">
          <CardHeader>
            <CardTitle className="text-sm">Quick links</CardTitle>
            <CardDescription className="text-xs">Common searches</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-1.5 text-sm">
            {[
              ["85%+ matches", "/jobs?minScore=85&sort=match"],
              ["Remote roles, 70%+ match", "/jobs?mode=remote&minScore=70"],
              ["₹15 LPA+ opportunities", "/jobs?minLpa=15&sort=salary"],
              ["Posted in the last 3 days", "/jobs?posted=3&sort=newest"],
              ["Preferred cities", `/jobs?location=${encodeURIComponent(prefs.preferredLocations[0] ?? "")}`],
              ["Saved jobs", "/saved"],
            ].map(([label, href]) => (
              <Link key={href} href={href} className="flex items-center justify-between rounded-md px-2 py-1.5 hover:bg-muted">
                {label} <ArrowRight className="size-3.5 text-muted-foreground" />
              </Link>
            ))}
          </CardContent>
        </Card>
      </section>

      <section className="mt-4">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-semibold">Most relevant recent opportunities</h2>
          <Link href="/recommended" className="text-xs text-muted-foreground hover:text-foreground">
            View all recommended →
          </Link>
        </div>
        <JobTable
          rows={recent}
          emptyTitle="No opportunities yet"
          emptyHint={
            <>
              Configure at least one source on <Link href="/sources" className="underline">Sources & Scans</Link> (e.g. an Adzuna key or a monitored company), then press <b>Scan Jobs Now</b>. You can also import a posting by URL.
            </>
          }
        />
      </section>
    </>
  );
}
