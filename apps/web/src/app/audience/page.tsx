"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { StatusBadge } from "@/components/StatusBadge";
import { Banner, Button, EmptyState, Field, PageHeader, Section, StepBar } from "@/components/ui";
import type { CommunicationJob, CommunicationRecipient } from "@/lib/types";
import type { RecipientSelectionMode } from "@crm/shared";

const EDITABLE_STATUSES = ["DRAFT", "VALIDATING", "READY_FOR_APPROVAL"];
const SELECTION_MODES: RecipientSelectionMode[] = ["ALL_ELIGIBLE", "FILTER", "MANUAL", "TEST_LIST"];

function AudiencePageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const jobIdParam = searchParams.get("job");
  const [jobs, setJobs] = useState<CommunicationJob[] | null>(null);
  const [selectedId, setSelectedId] = useState<string>("");
  const [recipients, setRecipients] = useState<CommunicationRecipient[]>([]);
  const [mode, setMode] = useState<RecipientSelectionMode>("ALL_ELIGIBLE");
  const [manualIds, setManualIds] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const loadJobs = useCallback(async () => {
    try {
      const data = await api.get<{ jobs: CommunicationJob[] }>("/api/communications");
      setJobs(data.jobs);
      const preferred = jobIdParam && data.jobs.some((j) => j.id === jobIdParam) ? jobIdParam : "";
      setSelectedId((current) => preferred || current || data.jobs[0]?.id || "");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return router.push("/login");
      setError(err instanceof ApiError ? err.message : "Failed to load jobs");
    }
  }, [router, jobIdParam]);

  useEffect(() => {
    loadJobs();
  }, [loadJobs]);

  const job = useMemo(() => jobs?.find((j) => j.id === selectedId) ?? null, [jobs, selectedId]);

  const loadRecipients = useCallback(async (jobId: string) => {
    const data = await api.get<{ recipients: CommunicationRecipient[] }>(`/api/communications/${jobId}/recipients`);
    setRecipients(data.recipients);
  }, []);

  useEffect(() => {
    if (!job) return;
    setMode(job.clientSelection?.mode ?? "ALL_ELIGIBLE");
    setManualIds(job.clientSelection?.clientIds?.join(", ") ?? "");
    loadRecipients(job.id).catch(() => setRecipients([]));
  }, [job, loadRecipients]);

  const editable = job ? EDITABLE_STATUSES.includes(job.status) : false;

  async function saveSelection() {
    if (!job) return;
    setBusy("save");
    setError(null);
    try {
      await api.patch(`/api/communications/${job.id}`, {
        clientSelection: {
          mode,
          clientIds: mode === "MANUAL" ? manualIds.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
        },
      });
      await loadJobs();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to save audience");
    } finally {
      setBusy(null);
    }
  }

  async function resolve() {
    if (!job) return;
    setBusy("resolve");
    setError(null);
    try {
      await api.post(`/api/communications/${job.id}/recipients`);
      await loadRecipients(job.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to resolve recipients");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <NavBar />
      <main className="page-shell">
        <StepBar step={2} />
        <PageHeader title="Audience" description="Choose which clients receive a communication and resolve the recipient list." />

        {error && <Banner>{error}</Banner>}

        <Section>
          <Field label="Communication">
            <select className="field-input max-w-md" value={selectedId} onChange={(e) => setSelectedId(e.target.value)}>
              {(jobs ?? []).map((j) => (
                <option key={j.id} value={j.id}>
                  {j.jobCode} — {j.communicationType} ({j.status})
                </option>
              ))}
            </select>
          </Field>
        </Section>

        {!job ? (
          <EmptyState>{jobs === null ? "Loading…" : "No communications yet — create one first."}</EmptyState>
        ) : (
          <>
            <Section
              title="Selection"
              action={
                <div className="flex items-center gap-3">
                  {!editable && <span className="text-xs text-ink-400">Frozen — {job.status.toLowerCase().replace(/_/g, " ")}</span>}
                  <Button busy={busy === "save"} disabled={!editable} onClick={saveSelection}>
                    Save
                  </Button>
                </div>
              }
            >
              <div className="max-w-md space-y-4">
                <Field label="Mode">
                  <select
                    className="field-input"
                    value={mode}
                    disabled={!editable}
                    onChange={(e) => setMode(e.target.value as RecipientSelectionMode)}
                  >
                    {SELECTION_MODES.map((m) => (
                      <option key={m} value={m}>
                        {m.replace(/_/g, " ")}
                      </option>
                    ))}
                  </select>
                </Field>
                {mode === "MANUAL" && (
                  <Field label="Client IDs" hint="Comma-separated">
                    <input
                      className="field-input"
                      value={manualIds}
                      disabled={!editable}
                      onChange={(e) => setManualIds(e.target.value)}
                    />
                  </Field>
                )}
                {mode === "TEST_LIST" && (
                  <p className="text-xs text-ink-400">
                    Resolves to everyone on your{" "}
                    <Link href="/test-recipients" className="text-accent-600 hover:underline">
                      Test Recipients
                    </Link>{" "}
                    list, regardless of basket — so you can preview/validate the whole flow with test data before switching back to a real
                    mode.
                  </p>
                )}
              </div>
            </Section>

            <Section
              title="Resolved recipients"
              action={
                <Button busy={busy === "resolve"} onClick={resolve}>
                  Resolve recipients
                </Button>
              }
            >
              {recipients.length === 0 ? (
                <EmptyState>
                  No recipients resolved yet. Make sure you've run "Update Clients" at least once, then click "Resolve recipients".
                </EmptyState>
              ) : (
                <div>
                  <p className="mb-3 text-xs text-ink-400">{recipients.length} recipient(s)</p>
                  <div className="divide-y divide-ink-150 border-t border-ink-150">
                    {recipients.map((r) => (
                      <div key={r.id} className="flex items-center justify-between py-2.5 text-[13px]">
                        <div className="flex items-center gap-3">
                          <span className="text-ink-700">
                            {r.snapshot.firstName} {r.snapshot.lastName}
                          </span>
                          <span className="font-mono text-xs text-ink-400">{r.snapshot.clientCode}</span>
                        </div>
                        <div className="flex items-center gap-4 text-xs text-ink-400">
                          <span>{r.snapshot.email ?? "—"}</span>
                          <span>{r.snapshot.phone ?? "—"}</span>
                          <StatusBadge status={r.emailStatus ?? r.whatsappStatus ?? "DRAFT"} />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </Section>

            <div className="flex justify-between pt-2">
              <Link href="/communications/new" className="btn btn-secondary btn-sm">
                ← Back to Basics
              </Link>
              <Link href={`/content?job=${job.id}`} className="btn btn-primary btn-md">
                Next: Content →
              </Link>
            </div>
          </>
        )}
      </main>
    </div>
  );
}

export default function AudiencePage() {
  return (
    <Suspense>
      <AudiencePageInner />
    </Suspense>
  );
}
