"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { BarRow, Banner, EmptyState, PageHeader, Section, StatTile } from "@/components/ui";
import type { AnalyticsReport } from "@/lib/types";

const STATUS_TONE: Record<string, string> = {
  DRAFT: "bg-ink-300",
  VALIDATING: "bg-amber-500",
  READY_FOR_APPROVAL: "bg-blue-500",
  APPROVED: "bg-accent-500",
  SCHEDULED: "bg-violet-500",
  SENDING: "bg-amber-500",
  SENT: "bg-emerald-500",
  PARTIALLY_FAILED: "bg-orange-500",
  FAILED: "bg-red-500",
  CANCELLED: "bg-ink-200",
};

const STATUS_ORDER = [
  "DRAFT",
  "VALIDATING",
  "READY_FOR_APPROVAL",
  "APPROVED",
  "SCHEDULED",
  "SENDING",
  "SENT",
  "PARTIALLY_FAILED",
  "FAILED",
  "CANCELLED",
];

function formatDateTime(value: string) {
  return new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

function formatMonth(value: string) {
  if (value === "unknown") return "Unscheduled";
  const [year, month] = value.split("-");
  return new Date(Number(year), Number(month) - 1, 1).toLocaleDateString("en-IN", { month: "short", year: "numeric" });
}

export default function AnalyticsPage() {
  const router = useRouter();
  const [report, setReport] = useState<AnalyticsReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<AnalyticsReport>("/api/communications/analytics")
      .then(setReport)
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) return router.push("/login");
        setError(err instanceof ApiError ? err.message : "Failed to load analytics");
      });
  }, [router]);

  if (error) {
    return (
      <div>
        <NavBar />
        <main className="page-shell">
          <Banner>{error}</Banner>
        </main>
      </div>
    );
  }

  if (!report) {
    return (
      <div>
        <NavBar />
        <main className="page-shell">
          <EmptyState>Loading…</EmptyState>
        </main>
      </div>
    );
  }

  const statusEntries = STATUS_ORDER.filter((s) => report.byStatus[s]).map((s) => [s, report.byStatus[s]] as const);
  const maxStatus = Math.max(1, ...statusEntries.map(([, v]) => v));
  const maxChannel = Math.max(1, ...Object.values(report.byChannel));
  const maxPortfolio = Math.max(1, ...report.byPortfolio.map((p) => p.jobCount));
  const maxMonth = Math.max(1, ...report.volumeByMonth.map((m) => m.count));
  const engagementEntries = Object.entries(report.emailEngagement);
  const maxEngagement = Math.max(1, ...engagementEntries.map(([, v]) => v));

  return (
    <div>
      <NavBar />
      <main className="page-shell">
        <PageHeader title="Analytics" description="Full activity report across every communication job." />

        <div className="mb-2 flex rounded-lg border border-ink-150 bg-white px-5 py-4 shadow-subtle">
          <StatTile label="Total communications" value={report.totals.jobs} />
          <StatTile label="Recipients reached" value={report.totals.recipients} />
          <StatTile label="Sent" value={report.totals.sentJobs} tone="text-emerald-600" />
          <StatTile label="Failed" value={report.totals.failedJobs} tone={report.totals.failedJobs > 0 ? "text-red-600" : undefined} />
        </div>

        <div className="grid grid-cols-2 gap-x-10">
          <Section title="By status">
            {statusEntries.length === 0 ? (
              <EmptyState>No jobs yet.</EmptyState>
            ) : (
              statusEntries.map(([status, count]) => (
                <BarRow key={status} label={status.replace(/_/g, " ")} value={count} max={maxStatus} tone={STATUS_TONE[status]} />
              ))
            )}
          </Section>

          <Section title="By channel">
            {Object.entries(report.byChannel).map(([channel, count]) => (
              <BarRow key={channel} label={channel} value={count} max={maxChannel} />
            ))}
          </Section>

          <Section title="By portfolio">
            {report.byPortfolio.length === 0 ? (
              <EmptyState>No jobs yet.</EmptyState>
            ) : (
              report.byPortfolio.map((p) => <BarRow key={p.portfolioCode} label={p.portfolioCode} value={p.jobCount} max={maxPortfolio} />)
            )}
          </Section>

          <Section title="Volume by month">
            {report.volumeByMonth.length === 0 ? (
              <EmptyState>No jobs yet.</EmptyState>
            ) : (
              report.volumeByMonth.map((m) => <BarRow key={m.month} label={formatMonth(m.month)} value={m.count} max={maxMonth} />)
            )}
          </Section>
        </div>

        <div className="grid grid-cols-2 gap-x-10">
          <Section title="Recipient delivery — email">
            {Object.entries(report.recipientDelivery.email).length === 0 ? (
              <EmptyState>No recipients resolved yet.</EmptyState>
            ) : (
              Object.entries(report.recipientDelivery.email).map(([status, count]) => (
                <BarRow
                  key={status}
                  label={status}
                  value={count}
                  max={Math.max(1, ...Object.values(report.recipientDelivery.email))}
                />
              ))
            )}
          </Section>

          <Section title="Recipient delivery — WhatsApp">
            {Object.entries(report.recipientDelivery.whatsapp).length === 0 ? (
              <EmptyState>No recipients resolved yet.</EmptyState>
            ) : (
              Object.entries(report.recipientDelivery.whatsapp).map(([status, count]) => (
                <BarRow
                  key={status}
                  label={status}
                  value={count}
                  max={Math.max(1, ...Object.values(report.recipientDelivery.whatsapp))}
                />
              ))
            )}
          </Section>
        </div>

        <Section title="Email engagement">
          {engagementEntries.length === 0 ? (
            <EmptyState>
              No engagement events recorded yet — these come from Zoho campaign syncs (triggered by viewing a job's
              report) and aren't available in mock mode.
            </EmptyState>
          ) : (
            <>
              {engagementEntries.map(([type, count]) => (
                <BarRow key={type} label={type} value={count} max={maxEngagement} />
              ))}
              <p className="mt-3 text-xs text-ink-400">
                Reflects Zoho campaign syncs recorded so far — only jobs whose report has been viewed are included.
              </p>
            </>
          )}
        </Section>

        <Section title="WhatsApp batches">
          <div className="grid grid-cols-4 gap-4 text-sm">
            <div>
              <p className="text-xs text-ink-400">Total batches</p>
              <p className="mt-0.5 text-lg font-semibold text-ink-950">{report.whatsapp.totalBatches}</p>
            </div>
            <div>
              <p className="text-xs text-ink-400">Triggered</p>
              <p className="mt-0.5 text-lg font-semibold text-ink-950">{report.whatsapp.triggered}</p>
            </div>
            <div>
              <p className="text-xs text-ink-400">Already triggered</p>
              <p className="mt-0.5 text-lg font-semibold text-ink-950">{report.whatsapp.alreadyTriggered}</p>
            </div>
            <div>
              <p className="text-xs text-ink-400">Ignored</p>
              <p className="mt-0.5 text-lg font-semibold text-ink-950">{report.whatsapp.ignored}</p>
            </div>
          </div>
        </Section>

        <Section title="Recent failures">
          {report.recentFailures.length === 0 ? (
            <EmptyState>No failed or partially failed jobs.</EmptyState>
          ) : (
            <div className="divide-y divide-ink-150 border-t border-ink-150">
              {report.recentFailures.map((f) => (
                <Link
                  key={f.id}
                  href={`/communications/${f.id}`}
                  className="flex items-center justify-between gap-4 py-2.5 text-[13px] transition-colors hover:bg-ink-50"
                >
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-xs text-ink-400">{f.jobCode}</span>
                    <span className="text-ink-700">
                      {f.communicationType} · {f.portfolioCode}
                    </span>
                  </div>
                  <div className="flex items-center gap-4 text-xs text-ink-400">
                    <span className="font-medium text-red-600">{f.status.replace(/_/g, " ")}</span>
                    <span>{formatDateTime(f.updatedAt)}</span>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </Section>
      </main>
    </div>
  );
}
