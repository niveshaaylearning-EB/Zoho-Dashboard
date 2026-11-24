"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { Banner, Button, EmptyState, Field, PageHeader, Section, StepBar } from "@/components/ui";
import type { CommunicationJob, CommunicationTemplate, StockCard } from "@/lib/types";
import { portfolioCodeToName } from "@crm/shared";

const EMPTY_CARD: StockCard = { badge: "", title: "", description: "" };
// Cards are asked for under 350 characters (see SYSTEM_PROMPT in stockCardExtractor.ts); anything
// past this gets flagged so a long card is never approved unnoticed. Flag only — never auto-trimmed,
// since cutting text could change its meaning or figures.
const LONG_CARD_CHARS = 400;

// Structured form for the "New Additions" (and, reused, the "Removals") cards on a Day 2 Rebalance email — replaces hand-typed
// HTML so anyone running a live send can fill this in without writing markup. The server compiles
// these into the actual card HTML (see renderStockCardsHtml in routes/communications.ts); nothing
// here is ever inserted into the email unescaped.
function StockCardsEditor({
  heading,
  emptyText,
  cards,
  editable,
  extracting,
  extractError,
  canReExtract,
  onChange,
  onReExtract,
}: {
  heading: string;
  // Shown instead of the default "waiting / add the URL" hint when there are no cards — removals
  // legitimately come back empty for most rebalances, which isn't something waiting to happen.
  emptyText?: string;
  cards: StockCard[];
  editable: boolean;
  extracting: boolean;
  extractError: string | null;
  canReExtract: boolean;
  onChange: (next: StockCard[]) => void;
  onReExtract: () => void;
}) {
  function updateCard(index: number, field: keyof StockCard, value: string) {
    onChange(cards.map((c, i) => (i === index ? { ...c, [field]: value } : c)));
  }
  function removeCard(index: number) {
    onChange(cards.filter((_, i) => i !== index));
  }
  function addCard() {
    onChange([...cards, { ...EMPTY_CARD }]);
  }

  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <p className="text-sm font-medium text-ink-700">{heading}</p>
        {editable && canReExtract && !extracting && (
          <button type="button" className="text-xs text-ink-500 hover:underline" onClick={onReExtract}>
            {cards.length > 0 ? "Re-read PDF" : "Read PDF now"}
          </button>
        )}
      </div>
      <p className="mb-4 text-xs text-ink-400">
        Filled in automatically from the portfolio report PDF — nothing to type unless something needs a tweak.{" "}
        <strong className="text-ink-600">Never name the actual company</strong> — SEBI guideline — describe the
        sector and positioning instead, e.g. &ldquo;Debt-Free Formulations Exporter&rdquo;, not the real name.
      </p>
      {extracting && (
        <div className="mb-4 flex items-center gap-2 rounded-md border border-ink-150 bg-ink-50 px-3 py-2.5 text-xs text-ink-500">
          <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-ink-300 border-t-ink-600" />
          Reading the portfolio report PDF and writing the cards — this takes a moment…
        </div>
      )}
      {extractError && !extracting && (
        <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700">{extractError}</div>
      )}
      {!extracting && cards.length === 0 && !extractError && (
        <p className="mb-4 text-xs text-ink-400">
          {emptyText ??
            (canReExtract ? "Waiting to read the PDF…" : "Add the Portfolio report url below first — cards are read from it automatically.")}
        </p>
      )}
      <div className="flex flex-col gap-4">
        {cards.map((card, index) => (
          <div key={index} className="rounded-lg border border-ink-150 p-4">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-xs font-medium uppercase tracking-wide text-ink-400">Card {index + 1}</span>
              {editable && (
                <button
                  type="button"
                  className="text-xs text-red-600 hover:underline"
                  onClick={() => removeCard(index)}
                >
                  Remove
                </button>
              )}
            </div>
            <div className="flex flex-col gap-3">
              <Field label="Sector badge" hint='Short sector label, e.g. "Pharma & Formulations" — not a company name'>
                <input
                  className="field-input"
                  value={card.badge}
                  disabled={!editable}
                  onChange={(e) => updateCard(index, "badge", e.target.value)}
                />
              </Field>
              <Field label="Title" hint='Descriptive positioning, e.g. "Debt-Free Formulations Exporter" — not a company name'>
                <input
                  className="field-input"
                  value={card.title}
                  disabled={!editable}
                  onChange={(e) => updateCard(index, "title", e.target.value)}
                />
              </Field>
              <Field label="Description">
                <textarea
                  className="field-input min-h-24"
                  value={card.description}
                  disabled={!editable}
                  onChange={(e) => updateCard(index, "description", e.target.value)}
                />
                <p className={`mt-1 text-xs ${card.description.length > LONG_CARD_CHARS ? "font-medium text-red-600" : "text-ink-400"}`}>
                  {card.description.length} characters
                  {card.description.length > LONG_CARD_CHARS && " — this card is long; trim it before approving (aim for under 350)."}
                </p>
              </Field>
            </div>
          </div>
        ))}
      </div>
      {editable && (
        <button type="button" className="btn btn-secondary btn-sm mt-4" onClick={addCard}>
          + Add card
        </button>
      )}
    </div>
  );
}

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
  // The "New Additions" cards (stock_cards_html) are filled in through this structured form, not
  // typed as raw HTML — so anyone running a live send can do it without writing markup, and a
  // stray "<" or "&" can't quietly break the email's layout the way it did when this was free text.
  const [stockCards, setStockCards] = useState<StockCard[]>([]);
  // Same shape and form for the "Removals" cards (removal_cards_html) — rendered by the server into
  // its own section below New Additions, and left out of the email entirely when this is empty.
  const [removalCards, setRemovalCards] = useState<StockCard[]>([]);
  // Which extraContent keys the user has actually typed into during this page load, plus whether
  // the cards were edited. Save/preview re-fetch the job and only override these onto the fresh
  // server data — otherwise a tab left open from before someone else's (or a script's) change
  // silently overwrites it with whatever was in memory when this tab's page first loaded. Reset
  // whenever the job switches.
  const [dirtyExtraKeys, setDirtyExtraKeys] = useState<Set<string>>(new Set());
  const [stockCardsDirty, setStockCardsDirty] = useState(false);
  const [removalCardsDirty, setRemovalCardsDirty] = useState(false);
  // Auto-extraction: once a job has a portfolio_report_url and no cards yet, the server reads the
  // PDF and writes the cards itself — nobody has to read the PDF or fill this in by hand. The ref
  // stops it firing more than once per job (e.g. once stockCards.length changes from 0 after it
  // succeeds).
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const autoExtractAttemptedRef = useRef<string | null>(null);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const emailIframeRef = useRef<HTMLIFrameElement>(null);
  // The iframe was locked to a tiny fixed height, forcing an internal scrollbar that showed only
  // a cramped slice of the email — nothing like the full, un-cropped view Zoho's own preview
  // shows. Measure the actual rendered content and size the iframe to fit it instead.
  const [emailPreviewHeight, setEmailPreviewHeight] = useState(600);

  function handleEmailPreviewLoad() {
    // Cross-origin once the iframe has navigated away from its srcDoc (e.g. a link inside it
    // opened without the sandbox blocking that) — contentWindow.document throws in that case
    // rather than returning null, so this must be guarded rather than just null-checked.
    try {
      const doc = emailIframeRef.current?.contentWindow?.document;
      if (doc) setEmailPreviewHeight(Math.max(doc.documentElement.scrollHeight, 300));
    } catch {
      // Ignore — the sandbox below prevents this in practice, but stay defensive.
    }
  }

  // Templates' CTA links (e.g. "Read the Portfolio Report") have no target="_blank" — inside an
  // unrestricted iframe, clicking one navigates the iframe itself away from the preview to that
  // external URL instead of opening a new tab. Injecting <base target="_blank"> makes every link
  // open in a real new tab regardless of the template's own markup.
  function withBlankTarget(html: string): string {
    return /<head[^>]*>/i.test(html)
      ? html.replace(/<head[^>]*>/i, (tag) => `${tag}<base target="_blank">`)
      : `<base target="_blank">${html}`;
  }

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
    const jobExtra = job.extraContent ?? {};
    const { stock_cards, removal_cards, ...plainExtra } = jobExtra as {
      stock_cards?: StockCard[];
      removal_cards?: StockCard[];
    } & Record<string, string>;
    setExtraContent(plainExtra);
    setStockCards(Array.isArray(stock_cards) ? stock_cards : []);
    setRemovalCards(Array.isArray(removal_cards) ? removal_cards : []);
    setDirtyExtraKeys(new Set());
    setStockCardsDirty(false);
    setRemovalCardsDirty(false);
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

  const runAutoExtraction = useCallback(
    async (jobId: string) => {
      setExtracting(true);
      setExtractError(null);
      try {
        const { job: updated } = await api.post<{ job: CommunicationJob }>(`/api/communications/${jobId}/extract-stock-cards`);
        const { stock_cards, removal_cards } = (updated.extraContent ?? {}) as {
          stock_cards?: StockCard[];
          removal_cards?: StockCard[];
        };
        setStockCards(Array.isArray(stock_cards) ? stock_cards : []);
        setRemovalCards(Array.isArray(removal_cards) ? removal_cards : []);
        setStockCardsDirty(false);
        setRemovalCardsDirty(false);
        await loadJobs();
      } catch (err) {
        setExtractError(
          err instanceof ApiError
            ? err.message
            : "Couldn't read the PDF automatically — check the cards below and fill in anything missing.",
        );
      } finally {
        setExtracting(false);
      }
    },
    [loadJobs],
  );

  // Fires once per job, the moment there's a URL to read and no cards yet — this is the whole
  // point: nobody has to notice an empty field or ask for this to be filled in, it just happens.
  // Deliberately reads the URL from `job` (the server-confirmed state, refreshed by loadJobs()
  // after a save) rather than the live `extraContent` field — that field updates on every
  // keystroke, long before Save has actually persisted it, and the server would correctly reject
  // an extraction attempt for a URL it doesn't have yet.
  useEffect(() => {
    if (!job || !editable) return;
    if (!extraVariables.includes("stock_cards_html")) return;
    if (stockCards.length > 0) return;
    const savedUrl = (job.extraContent as Record<string, unknown>)?.portfolio_report_url;
    if (typeof savedUrl !== "string" || !savedUrl) return;
    if (autoExtractAttemptedRef.current === job.id) return;
    autoExtractAttemptedRef.current = job.id;
    runAutoExtraction(job.id);
  }, [job, editable, extraVariables, stockCards.length, runAutoExtraction]);

  // Re-fetches the job right before a save and layers only the fields actually touched in this
  // session (plain keys + the cards, if edited) on top of that fresh data — so extraContent set by
  // someone/something else after this tab loaded (another tab, a direct fix) survives instead of
  // being silently overwritten by this tab's stale in-memory copy.
  async function resolveExtraContentForSave(currentJob: CommunicationJob): Promise<Record<string, string | StockCard[]>> {
    try {
      const { job: fresh } = await api.get<{ job: CommunicationJob }>(`/api/communications/${currentJob.id}`);
      const merged: Record<string, string | StockCard[]> = { ...(fresh.extraContent ?? {}) };
      for (const key of dirtyExtraKeys) merged[key] = extraContent[key] ?? "";
      if (stockCardsDirty) merged.stock_cards = stockCards;
      if (removalCardsDirty) merged.removal_cards = removalCards;
      return merged;
    } catch {
      const fallback: Record<string, string | StockCard[]> = { ...extraContent };
      if (stockCardsDirty) fallback.stock_cards = stockCards;
      if (removalCardsDirty) fallback.removal_cards = removalCards;
      return fallback;
    }
  }

  // After a save, the merged result becomes the new baseline — split back into the plain-field
  // state and the cards state (mirrors the job-load effect) so the UI reflects what was actually
  // persisted, and mark nothing dirty since local state now matches the server.
  function applyMergedExtraContent(merged: Record<string, string | StockCard[]>) {
    const { stock_cards, removal_cards, ...plainExtra } = merged as {
      stock_cards?: StockCard[];
      removal_cards?: StockCard[];
    } & Record<string, string>;
    setExtraContent(plainExtra);
    setStockCards(Array.isArray(stock_cards) ? stock_cards : []);
    setRemovalCards(Array.isArray(removal_cards) ? removal_cards : []);
    setDirtyExtraKeys(new Set());
    setStockCardsDirty(false);
    setRemovalCardsDirty(false);
  }

  async function saveTemplates() {
    if (!job) return;
    setBusy("save");
    setError(null);
    try {
      const mergedExtraContent = await resolveExtraContentForSave(job);
      await api.patch(`/api/communications/${job.id}`, {
        emailTemplateCode: job.channels.includes("EMAIL") ? emailTemplateCode || undefined : undefined,
        whatsappTemplateCode: job.channels.includes("WHATSAPP") ? whatsappTemplateCode || undefined : undefined,
        extraContent: mergedExtraContent,
      });
      applyMergedExtraContent(mergedExtraContent);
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
      const mergedExtraContent = await resolveExtraContentForSave(job);
      await api.patch(`/api/communications/${job.id}`, {
        emailTemplateCode: job.channels.includes("EMAIL") ? emailTemplateCode || undefined : undefined,
        whatsappTemplateCode: job.channels.includes("WHATSAPP") ? whatsappTemplateCode || undefined : undefined,
        extraContent: mergedExtraContent,
      });
      applyMergedExtraContent(mergedExtraContent);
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
                <div className="flex flex-col gap-6">
                  {extraVariables.map((name) => {
                    if (name === "stock_cards_html") {
                      return (
                        <StockCardsEditor
                          key={name}
                          heading="New Additions cards"
                          cards={stockCards}
                          editable={editable}
                          extracting={extracting}
                          extractError={extractError}
                          canReExtract={typeof job.extraContent?.portfolio_report_url === "string" && Boolean(job.extraContent.portfolio_report_url)}
                          onChange={(next) => {
                            setStockCards(next);
                            setStockCardsDirty(true);
                          }}
                          onReExtract={() => job && runAutoExtraction(job.id)}
                        />
                      );
                    }
                    if (name === "removal_cards_html") {
                      // Filled by the same PDF read as New Additions (that editor owns the re-read
                      // button and any error), so this one only shows the cards themselves.
                      return (
                        <StockCardsEditor
                          key={name}
                          heading="Removals cards"
                          emptyText="No removals in this rebalance — this section is left out of the email. Add a card if the PDF lists one."
                          cards={removalCards}
                          editable={editable}
                          extracting={extracting}
                          extractError={null}
                          canReExtract={false}
                          onChange={(next) => {
                            setRemovalCards(next);
                            setRemovalCardsDirty(true);
                          }}
                          onReExtract={() => {}}
                        />
                      );
                    }
                    const label = name.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
                    const isHtml = name.toLowerCase().includes("html");
                    return (
                      <Field key={name} label={label}>
                        {isHtml ? (
                          <textarea
                            className="field-input min-h-32 font-mono text-xs"
                            value={extraContent[name] ?? ""}
                            disabled={!editable}
                            onChange={(e) => {
                              const value = e.target.value;
                              setExtraContent((c) => ({ ...c, [name]: value }));
                              setDirtyExtraKeys((s) => new Set(s).add(name));
                            }}
                          />
                        ) : (
                          <input
                            className="field-input"
                            value={extraContent[name] ?? ""}
                            disabled={!editable}
                            onChange={(e) => {
                              const value = e.target.value;
                              setExtraContent((c) => ({ ...c, [name]: value }));
                              setDirtyExtraKeys((s) => new Set(s).add(name));
                            }}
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
                      <iframe
                        ref={emailIframeRef}
                        title="email-preview"
                        className="w-full"
                        style={{ height: emailPreviewHeight }}
                        srcDoc={withBlankTarget(preview.email.html ?? "")}
                        // allow-same-origin: needed to read contentWindow.document for the
                        // height measurement above. allow-popups(-to-escape-sandbox): lets a CTA
                        // link open in a real new tab. Deliberately no allow-top-navigation — a
                        // link click can never replace this app's own page.
                        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
                        onLoad={handleEmailPreviewLoad}
                      />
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
