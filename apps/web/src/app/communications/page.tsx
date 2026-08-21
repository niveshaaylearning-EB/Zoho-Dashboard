"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/apiClient";
import type { CommunicationJob } from "@/lib/types";
import { StatusBadge } from "@/components/StatusBadge";
import { NavBar } from "@/components/NavBar";
import { Banner, Button, EmptyState, PageHeader } from "@/components/ui";

const NEVER_DELETABLE_STATUSES = ["SENDING", "SENT", "PARTIALLY_FAILED", "FAILED"];

function formatCreatedAt(value: string) {
  return new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

export default function CommunicationsDashboard() {
  const router = useRouter();
  const [jobs, setJobs] = useState<CommunicationJob[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<{ jobs: CommunicationJob[] }>("/api/communications")
      .then((data) => setJobs(data.jobs))
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) {
          router.push("/login");
          return;
        }
        setError(err instanceof ApiError ? err.message : "Failed to load communications");
      });
  }, [router]);

  async function handleDelete(job: CommunicationJob) {
    if (NEVER_DELETABLE_STATUSES.includes(job.status)) return;
    const confirmed = window.confirm(
      job.status === "SCHEDULED"
        ? "This job is scheduled. Cancel it first from the job page before it can be deleted."
        : `Delete job ${job.jobCode}? This cannot be undone.`,
    );
    if (!confirmed) return;

    setError(null);
    setDeletingId(job.id);
    try {
      await api.delete(`/api/communications/${job.id}`);
      setJobs((prev) => prev?.filter((j) => j.id !== job.id) ?? prev);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to delete communication");
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div>
      <NavBar />
      <main className="page-shell max-w-6xl">
        <PageHeader
          title="Communication history"
          description="Every communication job, past and in progress."
          actions={
            <Link href="/communications/new">
              <Button variant="primary" size="md">
                New communication
              </Button>
            </Link>
          }
        />

        {error && <Banner>{error}</Banner>}

        {jobs?.length === 0 ? (
          <EmptyState>No communications yet.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-[13px]">
              <thead>
                <tr className="border-b border-ink-150 text-left text-[11px] font-medium uppercase tracking-wider text-ink-400">
                  <th className="py-2.5 pr-4 font-medium">Job code</th>
                  <th className="py-2.5 pr-4 font-medium">Communication</th>
                  <th className="py-2.5 pr-4 font-medium">Portfolio</th>
                  <th className="py-2.5 pr-4 font-medium">Send</th>
                  <th className="py-2.5 pr-4 font-medium">Channels</th>
                  <th className="py-2.5 pr-4 font-medium">Status</th>
                  <th className="py-2.5 pr-4 font-medium">Created</th>
                  <th className="py-2.5 pl-4 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-150">
                {jobs?.map((job) => {
                  const neverDeletable = NEVER_DELETABLE_STATUSES.includes(job.status);
                  return (
                    <tr key={job.id} className="group transition-colors hover:bg-ink-50">
                      <td className="whitespace-nowrap py-3 pr-4">
                        <Link href={`/communications/${job.id}`} className="font-mono text-xs font-medium text-ink-900 hover:text-accent-600">
                          {job.jobCode}
                        </Link>
                      </td>
                      <td className="py-3 pr-4 text-ink-700">{job.communicationType}</td>
                      <td className="py-3 pr-4 text-ink-500">{job.portfolioCode}</td>
                      <td className="whitespace-nowrap py-3 pr-4 text-ink-500">
                        {job.sendDate} {job.sendTime}
                      </td>
                      <td className="py-3 pr-4 text-ink-500">{job.channels.join(", ")}</td>
                      <td className="py-3 pr-4">
                        <StatusBadge status={job.status} />
                      </td>
                      <td className="whitespace-nowrap py-3 pr-4 text-ink-400">{formatCreatedAt(job.createdAt)}</td>
                      <td className="whitespace-nowrap py-3 pl-4 text-right">
                        {neverDeletable ? (
                          <span className="text-xs text-ink-300" title="Sent jobs can never be deleted through the app.">
                            Locked
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleDelete(job)}
                            disabled={deletingId === job.id}
                            className="text-xs font-medium text-ink-400 opacity-0 transition-opacity hover:text-red-600 group-hover:opacity-100 disabled:opacity-50"
                          >
                            {deletingId === job.id ? "Deleting…" : "Delete"}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </div>
  );
}
