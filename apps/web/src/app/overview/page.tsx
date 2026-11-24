"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { StatusBadge } from "@/components/StatusBadge";
import { Banner, Button, EmptyState, PageHeader, StatTile } from "@/components/ui";
import type { CommunicationJob } from "@/lib/types";

function formatDateTime(value: string) {
  return new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

export default function OverviewPage() {
  const router = useRouter();
  const [jobs, setJobs] = useState<CommunicationJob[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<{ jobs: CommunicationJob[] }>("/api/communications")
      .then((data) => setJobs(data.jobs))
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) return router.push("/login");
        setError(err instanceof ApiError ? err.message : "Failed to load communications");
      });
  }, [router]);

  const stats = useMemo(() => {
    const list = jobs ?? [];
    const inProgress = list.filter((j) => ["DRAFT", "VALIDATING", "READY_FOR_APPROVAL", "APPROVED"].includes(j.status));
    const scheduled = list.filter((j) => j.status === "SCHEDULED");
    const oneWeekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const sentThisWeek = list.filter((j) => j.status === "SENT" && new Date(j.updatedAt).getTime() >= oneWeekAgo);
    const needsAttention = list.filter((j) => j.status === "FAILED" || j.status === "PARTIALLY_FAILED");
    return { inProgress: inProgress.length, scheduled: scheduled.length, sentThisWeek: sentThisWeek.length, needsAttention: needsAttention.length };
  }, [jobs]);

  const recent = (jobs ?? []).slice(0, 8);

  return (
    <div>
      <NavBar />
      <main className="page-shell">
        <PageHeader
          title="Overview"
          description="Client communications across email and WhatsApp."
          actions={
            <Link href="/communications/new">
              <Button variant="primary" size="md">
                New communication
              </Button>
            </Link>
          }
        />

        {error && <Banner>{error}</Banner>}

        <div className="mb-10 flex rounded-lg border border-ink-150 bg-surface px-5 py-4 shadow-subtle">
          <StatTile label="In progress" value={stats.inProgress} />
          <StatTile label="Scheduled" value={stats.scheduled} />
          <StatTile label="Sent this week" value={stats.sentThisWeek} tone="text-emerald-600" />
          <StatTile label="Needs attention" value={stats.needsAttention} tone={stats.needsAttention > 0 ? "text-red-600" : undefined} />
        </div>

        <div>
          <div className="mb-4 flex items-center justify-between">
            <h2 className="section-label">Recent activity</h2>
            <Link href="/communications" className="text-xs font-medium text-accent-600 hover:text-accent-600/80">
              View all →
            </Link>
          </div>

          {jobs === null ? (
            <EmptyState>Loading…</EmptyState>
          ) : recent.length === 0 ? (
            <EmptyState>No communications yet. Create your first one to get started.</EmptyState>
          ) : (
            <div className="divide-y divide-ink-150 border-t border-ink-150">
              {recent.map((job) => (
                <Link
                  key={job.id}
                  href={`/communications/${job.id}`}
                  className="flex items-center justify-between gap-4 py-3 transition-colors hover:bg-ink-50"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="shrink-0 font-mono text-xs text-ink-400">{job.jobCode}</span>
                    <span className="truncate text-[13px] text-ink-700">
                      {job.communicationType} · {job.portfolioCode}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-6">
                    <span className="text-xs text-ink-400">{formatDateTime(job.createdAt)}</span>
                    <StatusBadge status={job.status} />
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
