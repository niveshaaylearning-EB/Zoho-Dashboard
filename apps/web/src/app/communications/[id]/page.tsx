"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { StatusBadge } from "@/components/StatusBadge";
import { Banner, Button, EmptyState, Field, PageHeader, Section, StepBar } from "@/components/ui";
import type { CommunicationJob, CommunicationRecipient } from "@/lib/types";
import type { Channel, ValidationResult } from "@crm/shared";

const EDITABLE_STATUSES = ["DRAFT", "VALIDATING", "READY_FOR_APPROVAL"];
const NEVER_DELETABLE_STATUSES = ["SENDING", "SENT", "PARTIALLY_FAILED", "FAILED"];
const CHANNEL_OPTIONS: Channel[] = ["EMAIL", "WHATSAPP"];

interface TestRecipient {
  id: string;
  name: string;
  email: string;
  phone: string;
}

interface ReportResponse {
  job: CommunicationJob;
  campaigns: Array<{ channel: string; zohoCampaignKey: string | null; status: string | null }>;
  recipientCount: number;
  eventCounts: Record<string, number>;
}

interface EditForm {
  communicationType: string;
  portfolioCode: string;
  communicationDate: string;
  sendDate: string;
  sendTime: string;
  timezone: string;
  channels: Channel[];
}

function editFormFromJob(job: CommunicationJob): EditForm {
  return {
    communicationType: job.communicationType,
    portfolioCode: job.portfolioCode,
    communicationDate: job.communicationDate,
    sendDate: job.sendDate,
    sendTime: job.sendTime,
    timezone: job.timezone,
    channels: job.channels,
  };
}

export default function CommunicationDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [job, setJob] = useState<CommunicationJob | null>(null);
  const [recipientCount, setRecipientCount] = useState(0);
  const [report, setReport] = useState<ReportResponse | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editForm, setEditForm] = useState<EditForm | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [testRecipients, setTestRecipients] = useState<TestRecipient[]>([]);
  const [selectedTestIds, setSelectedTestIds] = useState<string[]>([]);
  const [testSendResult, setTestSendResult] = useState<{
    names: string[];
    channels: { channel: string; ok: boolean; error?: string; note?: string }[];
  } | null>(null);
  const [realSendPassword, setRealSendPassword] = useState("");

  const loadJob = useCallback(async () => {
    try {
      const data = await api.get<{ job: CommunicationJob }>(`/api/communications/${params.id}`);
      setJob(data.job);
      const r = await api.get<{ recipients: CommunicationRecipient[] }>(`/api/communications/${params.id}/recipients`);
      setRecipientCount(r.recipients.length);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        router.push("/login");
        return;
      }
      setError(err instanceof ApiError ? err.message : "Failed to load job");
    }
  }, [params.id, router]);

  useEffect(() => {
    loadJob();
  }, [loadJob]);

  useEffect(() => {
    api
      .get<{ recipients: TestRecipient[] }>("/api/test-recipients")
      .then((data) => setTestRecipients(data.recipients))
      .catch(() => setTestRecipients([]));
  }, []);

  function toggleTestRecipient(id: string) {
    setSelectedTestIds((ids) => (ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]));
  }

  async function sendTest() {
    if (!job || selectedTestIds.length === 0) return;
    setBusy("send-test");
    setError(null);
    setTestSendResult(null);
    try {
      const data = await api.post<{ results: Record<string, { ok: boolean; error?: string; note?: string }> }>(
        `/api/communications/${job.id}/send-test`,
        { recipientIds: selectedTestIds },
      );
      const names = testRecipients.filter((r) => selectedTestIds.includes(r.id)).map((r) => r.name);
      const channelResults = Object.entries(data.results).map(([channel, r]) => ({ channel, ok: r.ok, error: r.error, note: r.note }));
      setTestSendResult({ names, channels: channelResults });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to send test");
    } finally {
      setBusy(null);
    }
  }

  function startEdit() {
    if (!job) return;
    setEditForm(editFormFromJob(job));
    setEditing(true);
  }

  function toggleEditChannel(channel: Channel) {
    setEditForm((f) =>
      f
        ? { ...f, channels: f.channels.includes(channel) ? f.channels.filter((c) => c !== channel) : [...f.channels, channel] }
        : f,
    );
  }

  async function saveEdit() {
    if (!job || !editForm) return;
    setBusy("edit");
    setError(null);
    try {
      await api.patch(`/api/communications/${job.id}`, editForm);
      setEditing(false);
      await loadJob();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to save changes");
    } finally {
      setBusy(null);
    }
  }

  async function deleteJob() {
    if (!job) return;
    const confirmed = window.confirm(`Delete job ${job.jobCode}? This cannot be undone.`);
    if (!confirmed) return;
    setDeleting(true);
    setError(null);
    try {
      await api.delete(`/api/communications/${job.id}`);
      router.push("/communications");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to delete job");
      setDeleting(false);
    }
  }

  async function runAction<T>(name: string, action: () => Promise<T>) {
    setBusy(name);
    setError(null);
    try {
      await action();
      await loadJob();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Failed to ${name}`);
    } finally {
      setBusy(null);
    }
  }

  if (!job) {
    return (
      <div>
        <NavBar />
        <main className="page-shell">{error ? <Banner>{error}</Banner> : "Loading…"}</main>
      </div>
    );
  }

  const validation = job.validationResult;

  return (
    <div>
      <NavBar />
      <main className="page-shell">
        <StepBar step={4} />
        <PageHeader
          title={job.jobCode}
          description={`${job.communicationType} · ${job.portfolioCode} · ${job.channels.join(" + ")}${job.sendNow ? " · Sends immediately once approved" : ""}`}
          actions={
            <>
              <StatusBadge status={job.status} />
              {EDITABLE_STATUSES.includes(job.status) && !editing && (
                <Button onClick={startEdit}>Edit</Button>
              )}
              {!NEVER_DELETABLE_STATUSES.includes(job.status) && (
                <Button variant="danger" busy={deleting} onClick={deleteJob}>
                  Delete
                </Button>
              )}
            </>
          }
        />

        {error && <Banner>{error}</Banner>}

        {editing && editForm ? (
          <Section
            title="Edit details"
            action={
              <div className="flex gap-2">
                <Button busy={busy === "edit"} onClick={saveEdit}>
                  Save changes
                </Button>
                <Button onClick={() => setEditing(false)}>Cancel</Button>
              </div>
            }
          >
            <div className="grid max-w-xl grid-cols-2 gap-5">
              <Field label="Communication type">
                <input
                  className="field-input"
                  value={editForm.communicationType}
                  onChange={(e) => setEditForm((f) => (f ? { ...f, communicationType: e.target.value } : f))}
                />
              </Field>
              <Field label="Portfolio code">
                <input
                  className="field-input"
                  value={editForm.portfolioCode}
                  onChange={(e) => setEditForm((f) => (f ? { ...f, portfolioCode: e.target.value } : f))}
                />
              </Field>
              <Field label="Communication date">
                <input
                  type="date"
                  className="field-input"
                  value={editForm.communicationDate}
                  onChange={(e) => setEditForm((f) => (f ? { ...f, communicationDate: e.target.value } : f))}
                />
              </Field>
              <Field label="Send date">
                <input
                  type="date"
                  className="field-input"
                  value={editForm.sendDate}
                  onChange={(e) => setEditForm((f) => (f ? { ...f, sendDate: e.target.value } : f))}
                />
              </Field>
              <Field label="Send time">
                <input
                  type="time"
                  className="field-input"
                  value={editForm.sendTime}
                  onChange={(e) => setEditForm((f) => (f ? { ...f, sendTime: e.target.value } : f))}
                />
              </Field>
              <Field label="Timezone">
                <input
                  className="field-input"
                  value={editForm.timezone}
                  onChange={(e) => setEditForm((f) => (f ? { ...f, timezone: e.target.value } : f))}
                />
              </Field>
            </div>
            <div className="mt-5">
              <Field label="Channels">
                <div className="flex gap-4">
                  {CHANNEL_OPTIONS.map((c) => (
                    <label key={c} className="flex items-center gap-2 text-sm text-ink-700">
                      <input type="checkbox" checked={editForm.channels.includes(c)} onChange={() => toggleEditChannel(c)} />
                      {c}
                    </label>
                  ))}
                </div>
              </Field>
            </div>
            <p className="mt-4 text-xs text-ink-400">
              Saving resets this job back to DRAFT and clears any previous validation, since content may need re-review.
            </p>
          </Section>
        ) : (
          <Section title="Schedule">
            <dl className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <dt className="text-xs text-ink-400">Communication date</dt>
                <dd className="mt-0.5 text-ink-900">{job.communicationDate}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-400">Send date/time</dt>
                <dd className="mt-0.5 text-ink-900">
                  {job.sendNow ? "Immediately, once approved" : `${job.sendDate} ${job.sendTime} (${job.timezone})`}
                </dd>
              </div>
            </dl>
          </Section>
        )}

        <Section title="Audience & content">
          <div className="flex divide-x divide-ink-150 rounded-md border border-ink-150">
            <Link href={`/audience?job=${job.id}`} className="flex-1 px-4 py-3 transition-colors hover:bg-ink-50">
              <p className="text-xs text-ink-400">Audience</p>
              <p className="mt-0.5 text-sm text-ink-900">
                {job.clientSelection.mode.replace(/_/g, " ")} · {recipientCount} recipient(s) resolved →
              </p>
            </Link>
            <Link href={`/content?job=${job.id}`} className="flex flex-1 items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-ink-50">
              <div>
                <p className="text-xs text-ink-400">Content</p>
                <div className="mt-0.5 space-y-0.5 text-sm text-ink-900">
                  {job.channels.includes("EMAIL") && <p>Email: {job.emailTemplateCode ?? "not chosen yet"}</p>}
                  {job.channels.includes("WHATSAPP") && <p>WhatsApp: {job.whatsappTemplateCode ?? "not chosen yet"}</p>}
                </div>
              </div>
              <span className="text-ink-400">→</span>
            </Link>
          </div>
        </Section>

        <Section
          title="Validation"
          action={
            <Button busy={busy === "validate"} onClick={() => runAction("validate", () => api.post(`/api/communications/${job.id}/validate`))}>
              Run validation
            </Button>
          }
        >
          <ValidationPanel label="Deterministic (blocking)" result={validation?.deterministic} />
          <ValidationPanel label="Claude content check (advisory)" result={validation?.ai} />
          {!validation && <EmptyState>Not validated yet.</EmptyState>}
        </Section>

        <Section title="Send a test first">
          <p className="mb-3 text-xs text-ink-400">
            Sends the real content, but only to the people checked below — nothing goes to real clients from here.
          </p>
          {testRecipients.length === 0 ? (
            <EmptyState>No test recipients yet — add some on the Test Recipients page.</EmptyState>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-3">
                {testRecipients.map((r) => (
                  <label key={r.id} className="flex items-center gap-2 rounded-md border border-ink-150 px-3 py-1.5 text-sm">
                    <input type="checkbox" checked={selectedTestIds.includes(r.id)} onChange={() => toggleTestRecipient(r.id)} />
                    {r.name} <span className="text-xs text-ink-400">({r.email})</span>
                  </label>
                ))}
              </div>
              <Button busy={busy === "send-test"} disabled={selectedTestIds.length === 0} onClick={sendTest}>
                Send test to selected
              </Button>
              {testSendResult && (
                <div className="rounded-md border border-ink-150 p-3 text-sm">
                  <p className="text-ink-700">To: {testSendResult.names.join(", ")}</p>
                  <div className="mt-1.5 space-y-0.5">
                    {testSendResult.channels.map((c) => (
                      <div key={c.channel}>
                        <p className={c.ok ? "text-emerald-600" : "text-red-600"}>
                          {c.channel}: {c.ok ? "sent ✓" : `FAILED — ${c.error}`}
                        </p>
                        {c.note && <p className="text-xs text-ink-400">{c.note}</p>}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </Section>

        <Section title="Approval & scheduling">
          <div className="flex flex-wrap items-end gap-2">
            <Button
              busy={busy === "approve"}
              disabled={job.status !== "READY_FOR_APPROVAL"}
              onClick={() => runAction("approve", () => api.post(`/api/communications/${job.id}/approve`))}
            >
              Approve
            </Button>
            {job.sendNow ? (
              job.status === "SCHEDULED" ? (
                <Button
                  busy={busy === "send"}
                  onClick={() => runAction("send", () => api.post(`/api/communications/${job.id}/send`, { password: realSendPassword }))}
                >
                  Retry send
                </Button>
              ) : (
                <Button
                  busy={busy === "sendNow"}
                  disabled={job.status !== "APPROVED"}
                  onClick={() =>
                    runAction("sendNow", async () => {
                      await api.post(`/api/communications/${job.id}/schedule`, { password: realSendPassword });
                      await api.post(`/api/communications/${job.id}/send`, { password: realSendPassword });
                    })
                  }
                >
                  Send now to all real clients
                </Button>
              )
            ) : (
              <>
                <Button
                  busy={busy === "schedule"}
                  disabled={job.status !== "APPROVED"}
                  onClick={() => runAction("schedule", () => api.post(`/api/communications/${job.id}/schedule`, { password: realSendPassword }))}
                >
                  Schedule with Zoho (all real clients)
                </Button>
                <Button
                  busy={busy === "send"}
                  disabled={job.status !== "SCHEDULED"}
                  onClick={() => runAction("send", () => api.post(`/api/communications/${job.id}/send`, { password: realSendPassword }))}
                >
                  Send now
                </Button>
              </>
            )}
            <Button
              busy={busy === "cancel"}
              disabled={["SENT", "CANCELLED", "FAILED"].includes(job.status)}
              onClick={() => runAction("cancel", () => api.post(`/api/communications/${job.id}/cancel`))}
            >
              Cancel
            </Button>
            <Field label="Password (required to send to all real clients)">
              <input
                type="password"
                className="field-input"
                value={realSendPassword}
                onChange={(e) => setRealSendPassword(e.target.value)}
                placeholder="Only needed for the buttons above marked 'all real clients'"
              />
            </Field>
          </div>
        </Section>

        <Section
          title="Report"
          action={
            <Button
              busy={busy === "report"}
              onClick={() => runAction("report", async () => setReport(await api.get<ReportResponse>(`/api/communications/${job.id}/report`)))}
            >
              Refresh report
            </Button>
          }
        >
          {report ? (
            <div className="space-y-3 text-sm">
              <p className="text-ink-600">{report.recipientCount} recipient(s)</p>
              <div className="divide-y divide-ink-150 border-t border-ink-150">
                {report.campaigns.map((c) => (
                  <div key={c.channel} className="flex items-center justify-between py-2">
                    <span className="text-ink-700">{c.channel}</span>
                    <span className="text-ink-400">
                      {c.status ?? "—"} {c.zohoCampaignKey ? `(${c.zohoCampaignKey})` : ""}
                    </span>
                  </div>
                ))}
              </div>
              <p className="text-xs text-ink-400">
                Events: {Object.entries(report.eventCounts).map(([k, v]) => `${k}: ${v}`).join(", ") || "none yet"}
              </p>
            </div>
          ) : (
            <EmptyState>No report loaded yet.</EmptyState>
          )}
        </Section>
      </main>
    </div>
  );
}

function ValidationPanel({ label, result }: { label: string; result?: ValidationResult | null }) {
  if (!result) return null;
  return (
    <div className="mb-4">
      <p className="mb-1.5 text-xs font-medium text-ink-500">
        {label} — <span className={result.passed ? "text-emerald-600" : "text-red-600"}>{result.passed ? "Passed" : "Failed"}</span>
      </p>
      {result.errors.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-sm text-red-600">
          {result.errors.map((e, i) => (
            <li key={i}>{e.message}</li>
          ))}
        </ul>
      )}
      {result.warnings.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-sm text-amber-600">
          {result.warnings.map((w, i) => (
            <li key={i}>{w.message}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
