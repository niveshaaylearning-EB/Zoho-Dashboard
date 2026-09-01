"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { Banner, Button, EmptyState, Field, PageHeader, Section, StepBar } from "@/components/ui";
import type { CommunicationJob, CommunicationTemplate } from "@/lib/types";
import { portfolioCodeToName } from "@crm/shared";

const EDITABLE_STATUSES = ["DRAFT", "VALIDATING", "READY_FOR_APPROVAL"];
// Variables every template can already rely on without the user typing anything (recipient
// personalization + the Rebalance type's date fields). Anything else a template declares is
// per-send content someone has to actually fill in — e.g. stock_cards_html/portfolio_report_url
// for Day 2 Rebalance.
const STANDARD_VARIABLES = new Set([
  "first_name",
  "last_name",
  "portfolio_name",
  "rebalance_date",
  "rebalance_date_short",
  "rebalance_date_long",
]);

interface PreviewResponse {
  recipientCount: number;
  email: { templateCode: string; subject: string | null; html: string | null } | null;
  whatsapp: { templateCode: string; content: string | null } | null;
}

function ContentPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const jobIdParam = searchParams.get("job");
  const [jobs, setJobs] = useState<CommunicationJob[] | null>(null);
  const [selectedId, setSelectedId] = useState<string>("");
  const [templates, setTemplates] = useState<CommunicationTemplate[]>([]);
  const [emailTemplateCode, setEmailTemplateCode] = useState("");
  const [whatsappTemplateCode, setWhatsappTemplateCode] = useState("");
  const [extraContent, setExtraContent] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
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
  const editable = job ? EDITABLE_STATUSES.includes(job.status) : false;

  useEffect(() => {
    if (!job) return;
    const savedEmail = job.emailTemplateCode ?? "";
    const savedWhatsapp = job.whatsappTemplateCode ?? "";
    setEmailTemplateCode(savedEmail);
    setWhatsappTemplateCode(savedWhatsapp);
    setExtraContent(job.extraContent ?? {});
    setPreview(null);
    api
      .get<{ templates: CommunicationTemplate[] }>(
        `/api/templates?portfolioCode=${job.portfolioCode}&communicationType=${encodeURIComponent(job.communicationType)}`,
      )
      .then((data) => {
        setTemplates(data.templates);
        // Auto-select the template for this portfolio when it's the only match on a channel.
        if (!savedEmail) {
          const matches = data.templates.filter((t) => t.channel === "EMAIL");
          if (matches.length === 1) setEmailTemplateCode(matches[0].templateCode);
        }
        if (!savedWhatsapp) {
          const matches = data.templates.filter((t) => t.channel === "WHATSAPP");
          if (matches.length === 1) setWhatsappTemplateCode(matches[0].templateCode);
        }
      })
      .catch(() => setTemplates([]));
  }, [job]);

  const emailTemplates = templates.filter((t) => t.channel === "EMAIL");
  const whatsappTemplates = templates.filter((t) => t.channel === "WHATSAPP");

  // Per-send variables the selected template(s) need beyond the standard set — these have no
  // sensible default, so someone has to fill them in before this job can be sent.
  const extraVariables = useMemo(() => {
    const selected = templates.filter((t) => t.templateCode === emailTemplateCode || t.templateCode === whatsappTemplateCode);
    const names = new Set<string>();
    for (const t of selected) for (const v of t.variables ?? []) if (!STANDARD_VARIABLES.has(v)) names.add(v);
    return [...names];
  }, [templates, emailTemplateCode, whatsappTemplateCode]);

  async function saveTemplates() {
    if (!job) return;
    setBusy("save");
    setError(null);
    try {
      await api.patch(`/api/communications/${job.id}`, {
        emailTemplateCode: job.channels.includes("EMAIL") ? emailTemplateCode || undefined : undefined,
        whatsappTemplateCode: job.channels.includes("WHATSAPP") ? whatsappTemplateCode || undefined : undefined,
        extraContent,
      });
      await loadJobs();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to save templates");
    } finally {
      setBusy(null);
    }
  }

  async function generatePreview() {
    if (!job) return;
    setBusy("preview");
    setError(null);
    try {
      // Save whatever's currently selected first — otherwise the preview silently uses
      // whichever template codes were last persisted, which can be stale or blank for a
      // channel the user only just picked (e.g. an auto-matched WhatsApp template that was
      // never explicitly saved).
      await api.patch(`/api/communications/${job.id}`, {
        emailTemplateCode: job.channels.includes("EMAIL") ? emailTemplateCode || undefined : undefined,
        whatsappTemplateCode: job.channels.includes("WHATSAPP") ? whatsappTemplateCode || undefined : undefined,
        extraContent,
      });
      const data = await api.post<PreviewResponse>(`/api/communications/${job.id}/preview`);
      setPreview(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to generate preview");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <NavBar />
      <main className="page-shell">
        <StepBar step={3} />
        <PageHeader title="Content + Preview" description="Assign templates and preview exactly what recipients will see." />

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
              title="Templates"
              action={
                <div className="flex items-center gap-3">
                  {!editable && <span className="text-xs text-ink-400">Frozen — {job.status.toLowerCase().replace(/_/g, " ")}</span>}
                  <Button busy={busy === "save"} disabled={!editable} onClick={saveTemplates}>
                    Save
                  </Button>
                </div>
              }
            >
              <div className="grid max-w-xl grid-cols-2 gap-5">
                {job.channels.includes("EMAIL") && (
                  <Field label="Email template" hint={`Auto-matched to ${portfolioCodeToName(job.portfolioCode)}`}>
                    <select
                      className="field-input"
                      value={emailTemplateCode}
                      disabled={!editable}
                      onChange={(e) => setEmailTemplateCode(e.target.value)}
                    >
                      <option value="">Select a template…</option>
                      {emailTemplates.map((t) => (
                        <option key={t.templateCode} value={t.templateCode}>
                          {t.templateCode}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                {job.channels.includes("WHATSAPP") && (
                  <Field label="WhatsApp template" hint={`Auto-matched to ${portfolioCodeToName(job.portfolioCode)}`}>
                    <select
                      className="field-input"
                      value={whatsappTemplateCode}
                      disabled={!editable}
                      onChange={(e) => setWhatsappTemplateCode(e.target.value)}
                    >
                      <option value="">Select a template…</option>
                      {whatsappTemplates.map((t) => (
                        <option key={t.templateCode} value={t.templateCode}>
                          {t.templateCode}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
              </div>
            </Section>

            {extraVariables.length > 0 && (
              <Section
                title="Additional content"
                action={
                  <Button busy={busy === "save"} disabled={!editable} onClick={saveTemplates}>
                    Save
                  </Button>
                }
              >
                <p className="mb-4 text-xs text-ink-400">
                  This template needs this filled in for every send — it isn't recipient-specific, it's the same for
                  everyone this job goes to.
                </p>
                <div className="flex flex-col gap-5">
                  {extraVariables.map((name) => {
                    const label = name.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
                    const isHtml = name.toLowerCase().includes("html");
                    return (
                      <Field key={name} label={label}>
                        {isHtml ? (
                          <textarea
                            className="field-input min-h-32 font-mono text-xs"
                            value={extraContent[name] ?? ""}
                            disabled={!editable}
                            onChange={(e) => setExtraContent((c) => ({ ...c, [name]: e.target.value }))}
                          />
                        ) : (
                          <input
                            className="field-input"
                            value={extraContent[name] ?? ""}
                            disabled={!editable}
                            onChange={(e) => setExtraContent((c) => ({ ...c, [name]: e.target.value }))}
                          />
                        )}
                      </Field>
                    );
                  })}
                </div>
              </Section>
            )}

            <Section
              title="Preview"
              action={
                <Button busy={busy === "preview"} onClick={generatePreview}>
                  Generate preview
                </Button>
              }
            >
              {!preview ? (
                <EmptyState>No preview generated yet.</EmptyState>
              ) : (
                <div className="space-y-5">
                  {preview.email && (
                    <div className="card overflow-hidden">
                      <div className="border-b border-ink-150 bg-ink-50 px-4 py-2.5">
                        <p className="text-xs font-medium text-ink-500">Email — {preview.email.subject}</p>
                      </div>
                      <iframe title="email-preview" className="h-72 w-full" srcDoc={preview.email.html ?? ""} />
                    </div>
                  )}
                  {preview.whatsapp && (
                    <div>
                      <p className="mb-2 text-xs font-medium text-ink-500">WhatsApp</p>
                      <div className="max-w-sm rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
                        {preview.whatsapp.content}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </Section>

            <div className="flex justify-between pt-2">
              <Link href={`/audience?job=${job.id}`} className="btn btn-secondary btn-sm">
                ← Back to Audience
              </Link>
              <Link href={`/communications/${job.id}`} className="btn btn-primary btn-md">
                Next: Review &amp; Send →
              </Link>
            </div>
          </>
        )}
      </main>
    </div>
  );
}

export default function ContentPage() {
  return (
    <Suspense>
      <ContentPageInner />
    </Suspense>
  );
}
