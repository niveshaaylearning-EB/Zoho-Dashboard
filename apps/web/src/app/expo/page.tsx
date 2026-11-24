"use client";

import Link from "next/link";
import { BarRow, EmptyState, Section, Banner } from "@/components/ui";
import { CATEGORY_LABELS, EventTable, ExpoShell, Kpi, PIPELINE_LABELS, RunningNotice, fmtDate, fmtWhen, inr, useLoad } from "@/components/expo";
import type { ExpoEvent, ExpoRun } from "@/lib/expoTypes";

interface Dashboard {
  thresholds: { high: number; strong: number };
  kpis: Record<"upcoming30" | "upcoming90" | "upcoming180" | "newThisWeek" | "highPriority" | "equity" | "aif" | "distribution" | "unverified", number>;
  top: ExpoEvent[];
  deadlines: { id: string; name: string; registrationDeadline: string; city: string | null }[];
  byCity: { label: string; n: number }[];
  byCategory: { label: string; n: number }[];
  pipeline: { status: string; n: number }[];
  lastRun: ExpoRun | null;
  running: string | null;
}

export default function ExpoDashboard() {
  const { data, error } = useLoad<Dashboard>("/api/expo/dashboard");
  const k = data?.kpis;
  const maxCity = Math.max(1, ...(data?.byCity.map((c) => c.n) ?? [0]));
  const maxCat = Math.max(1, ...(data?.byCategory.map((c) => c.n) ?? [0]));

  return (
    <ExpoShell title="Executive Dashboard" description="Finance, fintech, wealth and distributor events across India — what's coming, what's worth it, and what needs a decision.">
      {error && <Banner>{error}</Banner>}
      <RunningNotice running={data?.running} />
      {!data ? (
        <EmptyState>Loading…</EmptyState>
      ) : (
        <div className="space-y-8">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            <Kpi label="Next 30 days" value={k!.upcoming30} href="/expo/calendar" />
            <Kpi label="Next 90 days" value={k!.upcoming90} href="/expo/events" />
            <Kpi label="Next 180 days" value={k!.upcoming180} href="/expo/events" />
            <Kpi label="New this week" value={k!.newThisWeek} href="/expo/radar" />
            <Kpi label={`High priority (${data.thresholds.high}+)`} value={k!.highPriority} href="/expo/opportunities" tone="text-accent-500" />
            <Kpi label={`Strong for equity basket (${data.thresholds.strong}+)`} value={k!.equity} href="/expo/events?product=equity&sort=equity" />
            <Kpi label={`Strong for AIF (${data.thresholds.strong}+)`} value={k!.aif} href="/expo/aif" />
            <Kpi label={`Strong for distribution (${data.thresholds.strong}+)`} value={k!.distribution} href="/expo/distributor" />
            <Kpi label="Unverified" value={k!.unverified} href="/expo/events?verification=UNVERIFIED" tone="text-gold-600" />
            <Kpi label="Last run" value={data.lastRun ? fmtWhen(data.lastRun.startedAt) : "Never"} href="/expo/runs" />
          </div>

          <Section title="Top opportunities" action={<Link href="/expo/opportunities" className="text-xs text-ink-500 hover:text-ink-900">All opportunities →</Link>}>
            {data.top.length ? <EventTable events={data.top} /> : <EmptyState>No upcoming events yet. Run a discovery from Sources & Search Runs, or paste an event link there.</EmptyState>}
          </Section>

          <div className="grid gap-8 lg:grid-cols-2 [&>section]:border-t-0 [&>section]:pt-0">
            <Section title="Registration deadlines (next 30 days)">
              {data.deadlines.length ? (
                <ul className="divide-y divide-ink-100 text-[13px]">
                  {data.deadlines.map((d) => (
                    <li key={d.id} className="flex justify-between gap-4 py-2">
                      <Link href={`/expo/events/${d.id}`} className="truncate text-ink-900 hover:underline">
                        {d.name}
                      </Link>
                      <span className="shrink-0 text-ink-500">{fmtDate(d.registrationDeadline)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState>No deadlines in the next 30 days.</EmptyState>
              )}
            </Section>
            <Section title="Pipeline">
              {data.pipeline.length ? (
                data.pipeline.map((p) => <BarRow key={p.status} label={PIPELINE_LABELS[p.status] ?? p.status} value={p.n} max={Math.max(...data.pipeline.map((x) => x.n))} tone="bg-cobalt-500" />)
              ) : (
                <EmptyState>Nothing in the pipeline yet.</EmptyState>
              )}
            </Section>
            <Section title="Upcoming events by city">
              {data.byCity.length ? data.byCity.map((c) => <BarRow key={c.label} label={c.label} value={c.n} max={maxCity} tone="bg-terra-500" />) : <EmptyState>No data yet.</EmptyState>}
            </Section>
            <Section title="Upcoming events by category">
              {data.byCategory.length ? data.byCategory.map((c) => <BarRow key={c.label} label={CATEGORY_LABELS[c.label] ?? c.label} value={c.n} max={maxCat} tone="bg-accent-500" />) : <EmptyState>No data yet.</EmptyState>}
            </Section>
          </div>

          {data.lastRun && (
            <p className="text-xs text-ink-400">
              Last run {fmtWhen(data.lastRun.startedAt)} · {data.lastRun.status.toLowerCase()} · {data.lastRun.newEventsCount} new, {data.lastRun.updatedCount} updated · cost {inr(data.lastRun.searchCostInr + data.lastRun.aiCostInr)}
            </p>
          )}
        </div>
      )}
    </ExpoShell>
  );
}
