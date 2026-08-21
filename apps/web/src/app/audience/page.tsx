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
import { parseContactPhoneCsv } from "@/lib/csv";

interface ParsedContact {
  email: string;
  firstName: string;
  lastName?: string;
  phone: string;
}

interface ApplyResult {
  clientsCreated: number;
  clientsUpdated: number;
  portfolioLinksCreated: number;
  portfolioLinksRemoved: number;
  zoho: { attempted: number; pushed: number; failed: number; errors: string[] } | null;
}

const EDITABLE_STATUSES = ["DRAFT", "VALIDATING", "READY_FOR_APPROVAL"];
const SELECTION_MODES: RecipientSelectionMode[] = ["ALL_ELIGIBLE", "FILTER", "MANUAL"];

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
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [allowedLists, setAllowedLists] = useState<{ key: string; name: string }[]>([]);
  const [selectedListKey, setSelectedListKey] = useState<string>("");

  const [fileContacts, setFileContacts] = useState<ParsedContact[] | null>(null);
  const [fileMatchedCount, setFileMatchedCount] = useState(0);
  const [fileTotalRows, setFileTotalRows] = useState(0);
  const [zohoLists, setZohoLists] = useState<{ key: string; name: string }[]>([]);
  const [zohoListsLoaded, setZohoListsLoaded] = useState(false);
  const [selectedZohoListKey, setSelectedZohoListKey] = useState("");
  const [zohoPushLimit, setZohoPushLimit] = useState("5");
  const [applyResult, setApplyResult] = useState<ApplyResult | null>(null);

  useEffect(() => {
    api
      .get<{ lists: { key: string; name: string }[] }>("/api/communications/allowed-audience-lists")
      .then((data) => {
        setAllowedLists(data.lists);
        setSelectedListKey((current) => current || data.lists[0]?.key || "");
      })
      .catch(() => setAllowedLists([]));
  }, []);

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

  async function syncFromJay() {
    if (!job || !selectedListKey) return;
    const listName = allowedLists.find((l) => l.key === selectedListKey)?.name ?? "list";
    setBusy("sync");
    setError(null);
    setSyncMessage(null);
    try {
      const result = await api.post<{
        totalContacts: number;
        clientsCreated: number;
        clientsExisting: number;
        portfolioLinksCreated: number;
        portfolioLinksRemoved: number;
      }>(`/api/communications/${job.id}/sync-jay-audience`, { listKey: selectedListKey });
      setSyncMessage(
        `Pulled ${result.totalContacts} contact(s) from "${listName}" — ${result.clientsCreated} new, ` +
          `${result.portfolioLinksCreated} newly linked to this portfolio` +
          (result.portfolioLinksRemoved > 0
            ? `. Removed ${result.portfolioLinksRemoved} contact(s) left over from a previously-synced test list.`
            : "."),
      );
      await api.post(`/api/communications/${job.id}/recipients`);
      await loadRecipients(job.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Failed to sync from "${listName}"`);
    } finally {
      setBusy(null);
    }
  }

  async function handlePhoneCsvUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !job) return;
    setBusy("phone-import");
    setError(null);
    setSyncMessage(null);
    try {
      const text = await file.text();
      const { rows, skipped } = parseContactPhoneCsv(text);
      if (rows.length === 0) throw new Error("No rows with both an email and a mobile/phone number were found in that file.");
      const result = await api.post<{ submitted: number; matched: number }>("/api/communications/import-phone-numbers", { rows });
      setSyncMessage(
        `Imported phone numbers: ${result.matched} of ${result.submitted} row(s) matched an existing client` +
          (skipped > 0 ? ` (${skipped} row(s) in the file had no email or no number and were skipped).` : "."),
      );
      await loadRecipients(job.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to import phone numbers from that CSV");
    } finally {
      setBusy(null);
    }
  }

  async function loadZohoLists() {
    if (zohoListsLoaded) return;
    setBusy("zoho-lists");
    setError(null);
    try {
      const data = await api.get<{ lists: { key: string; name: string }[] }>("/api/audience-file/zoho-lists");
      setZohoLists(data.lists);
      setZohoListsLoaded(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load Zoho mailing lists");
    } finally {
      setBusy(null);
    }
  }

  async function handleAudienceFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !job) return;
    setBusy("file-parse");
    setError(null);
    setApplyResult(null);
    setFileContacts(null);
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("portfolioCode", job.portfolioCode);
      const data = await api.postFormData<{ contacts: ParsedContact[]; matchedCount: number; totalRowsInFile: number }>(
        "/api/audience-file/parse",
        formData,
      );
      setFileContacts(data.contacts);
      setFileMatchedCount(data.matchedCount);
      setFileTotalRows(data.totalRowsInFile);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to parse that file");
    } finally {
      setBusy(null);
    }
  }

  async function applyAudienceFile() {
    if (!job || !fileContacts) return;
    setBusy("file-apply");
    setError(null);
    try {
      const limit = Number(zohoPushLimit) || 0;
      const result = await api.post<ApplyResult>("/api/audience-file/apply", {
        portfolioCode: job.portfolioCode,
        contacts: fileContacts,
        zohoListKey: selectedZohoListKey || undefined,
        zohoPushLimit: limit > 0 ? limit : undefined,
      });
      setApplyResult(result);
      await api.post(`/api/communications/${job.id}/recipients`);
      await loadRecipients(job.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to apply the audience replacement");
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
        {syncMessage && <Banner tone="success">{syncMessage}</Banner>}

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
              </div>
            </Section>

            <Section
              title="Resolved recipients"
              action={
                <div className="flex items-center gap-3">
                  <select
                    className="field-input"
                    value={selectedListKey}
                    onChange={(e) => setSelectedListKey(e.target.value)}
                    title="Only these test lists can be synced — everything else in the account is a real client list"
                  >
                    {allowedLists.map((l) => (
                      <option key={l.key} value={l.key}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                  <Button busy={busy === "sync"} disabled={!selectedListKey} onClick={syncFromJay}>
                    Sync from list
                  </Button>
                  <label className="btn btn-secondary btn-sm cursor-pointer">
                    {busy === "phone-import" ? "Importing…" : "Import phone numbers (CSV)"}
                    <input type="file" accept=".csv,text/csv" className="hidden" onChange={handlePhoneCsvUpload} disabled={busy === "phone-import"} />
                  </label>
                  <Button busy={busy === "resolve"} onClick={resolve}>
                    Resolve recipients
                  </Button>
                </div>
              }
            >
              {recipients.length === 0 ? (
                <EmptyState>No recipients resolved yet.</EmptyState>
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

            <Section
              title="Replace audience from subscription file"
              action={
                <label className="btn btn-secondary btn-sm cursor-pointer">
                  {busy === "file-parse" ? "Parsing…" : "Upload subscription file (.xlsx)"}
                  <input type="file" accept=".xlsx" className="hidden" onChange={handleAudienceFileUpload} disabled={busy === "file-parse"} />
                </label>
              }
            >
              <p className="mb-3 text-xs text-ink-400">
                Upload the FlatFee/AuM subscription export. Rows are matched to this job's portfolio ({job.portfolioCode}) and filtered to
                active subscribers only (SUBSCRIBED, GRACE PERIOD, or SUBSCRIBED_USER_CANCELLED on their latest billing cycle). This replaces
                the portfolio's file-imported audience — it does not touch contacts that came from elsewhere.
              </p>

              {fileContacts && (
                <div className="space-y-4">
                  <p className="text-sm text-ink-700">
                    Found <strong>{fileMatchedCount}</strong> active subscriber(s) for this portfolio out of {fileTotalRows} total row(s) in
                    the file.
                  </p>

                  <div className="max-w-md space-y-3 rounded-md border border-ink-150 p-3">
                    <Field label="Also push these contacts into a Zoho list" hint="Loads your real Zoho mailing lists on first open">
                      <select
                        className="field-input"
                        value={selectedZohoListKey}
                        onFocus={loadZohoLists}
                        onChange={(e) => setSelectedZohoListKey(e.target.value)}
                      >
                        <option value="">Don't push to Zoho — dashboard only</option>
                        {zohoLists.map((l) => (
                          <option key={l.key} value={l.key}>
                            {l.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                    {selectedZohoListKey && (
                      <Field label="Test with only the first N contacts" hint="Try a small number first before pushing all of them to Zoho">
                        <input
                          className="field-input"
                          type="number"
                          min={1}
                          value={zohoPushLimit}
                          onChange={(e) => setZohoPushLimit(e.target.value)}
                        />
                      </Field>
                    )}
                  </div>

                  <Button busy={busy === "file-apply"} onClick={applyAudienceFile}>
                    Apply — replace audience{selectedZohoListKey ? " and push to Zoho" : ""}
                  </Button>

                  {applyResult && (
                    <div className="rounded-md border border-ink-150 bg-ink-50 p-3 text-sm text-ink-700">
                      <p>
                        {applyResult.clientsCreated} client(s) created, {applyResult.clientsUpdated} updated, {applyResult.portfolioLinksCreated}{" "}
                        newly linked to this portfolio, {applyResult.portfolioLinksRemoved} previous file-imported link(s) removed.
                      </p>
                      {applyResult.zoho && (
                        <p className="mt-1">
                          Zoho push: {applyResult.zoho.pushed} succeeded, {applyResult.zoho.failed} failed out of {applyResult.zoho.attempted}{" "}
                          attempted.
                          {applyResult.zoho.errors.length > 0 && (
                            <span className="mt-1 block text-xs text-red-600">{applyResult.zoho.errors.slice(0, 3).join("; ")}</span>
                          )}
                        </p>
                      )}
                    </div>
                  )}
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
