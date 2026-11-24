"use client";

import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { api } from "@/lib/apiClient";
import { Banner, Button, EmptyState, Field, Section } from "@/components/ui";
import { CATEGORY_LABELS, ExpoShell, PIPELINE_LABELS, PriorityPill, ScoreCell, VerificationBadge, fmtDate, fmtRange, fmtWhen, inr, money, realProducts, useLoad } from "@/components/expo";
import type { ExpoEvent, ProductScore } from "@/lib/expoTypes";

interface Detail {
  event: ExpoEvent;
  sources: { id: string; url: string; sourceType: string; sourceName: string | null; evidenceSnippet: string | null; officialFlag: boolean; credibility: number; fetchedAt: string }[];
  updates: { id: string; field: string; oldValue: string | null; newValue: string | null; changeType: string; sourceUrl: string | null; needsReview: boolean; detectedAt: string }[];
  actions: { id: string; actionType: string; ownerId: string | null; dueDate: string | null; status: string; outcome: string | null }[];
  notes: { id: string; note: string; createdAt: string; userName: string | null }[];
  analyses: { id: string; kind: string; model: string; createdAt: string }[];
  editions: { id: string; name: string; startDate: string | null; city: string | null }[];
  duplicateOf: { id: string; name: string; startDate: string | null; city: string | null } | null;
  owners: { id: string; name: string | null; email: string }[];
  config: { bands: Record<string, number>; costAssumptions: { originCity: string; travelPerPersonInr: number; hotelPerNightInr: number; staffPerDayInr: number; people: number } };
}

const PRODUCT_LABEL = { equity: "Equity basket", aif: "AIF", distribution: "Distribution" } as const;
const humanKey = (k: string) => k.replace(/_/g, " ").replace(/\b(ifa|mfd|aif|hni|uhni)\b/gi, (m) => m.toUpperCase()).replace(/^./, (c) => c.toUpperCase());

function ScoreCard({ product, s }: { product: keyof typeof PRODUCT_LABEL; s: ProductScore | undefined }) {
  if (!s) return null;
  return (
    <div className="card px-4 py-3">
      <div className="flex items-baseline justify-between">
        <p className="text-sm font-medium text-ink-900">{PRODUCT_LABEL[product]}</p>
        <span className="text-2xl">
          <ScoreCell score={s.score} />
        </span>
      </div>
      <p className="mt-1 text-xs text-ink-500">{s.rationale}</p>
      <ul className="mt-3 space-y-1.5">
        {s.breakdown.map((b) => (
          <li key={b.key} className="text-xs" title={b.evidence}>
            <div className="flex justify-between text-ink-600">
              <span>
                {humanKey(b.key)} <span className="text-ink-300">· {b.weight}%</span>
                {!b.explicit && <span className="ml-1 text-gold-600">(inferred)</span>}
              </span>
              <span className="tabular-nums text-ink-800">{b.score}</span>
            </div>
            <div className="mt-0.5 h-1 rounded-full bg-ink-100">
              <div className="h-1 rounded-full bg-navy-500" style={{ width: `${b.score}%` }} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

function EventDetail() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const params = useSearchParams();
  const { data, error, reload } = useLoad<Detail>(`/api/expo/events/${id}`);
  const [msg, setMsg] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Decision form
  const [decision, setDecision] = useState<string>(params.get("decide") ?? "");
  const [ownerId, setOwnerId] = useState("");
  const [nextAction, setNextAction] = useState("");
  const [nextDue, setNextDue] = useState("");
  const [reason, setReason] = useState("");
  // Notes / actions
  const [note, setNote] = useState("");
  const [actionText, setActionText] = useState("");
  const [actionOwner, setActionOwner] = useState("");
  const [actionDue, setActionDue] = useState("");
  // Costs / ROI / outcome
  const [costs, setCosts] = useState<Record<string, string>>({});
  const [roi, setRoi] = useState<Record<string, string>>({});
  const [outcome, setOutcome] = useState<Record<string, string>>({});
  // Fact corrections
  const [editing, setEditing] = useState(false);
  const [facts, setFacts] = useState<Record<string, string>>({});

  const e = data?.event;
  useEffect(() => {
    if (!e) return;
    setOwnerId(e.ownerId ?? "");
    setNextAction(e.nextAction ?? "");
    setNextDue(e.nextActionDue ?? "");
    setReason(e.rejectionReason ?? "");
    setCosts(Object.fromEntries(Object.entries(e.costs ?? {}).map(([k, v]) => [k, v == null ? "" : String(v)])));
    setRoi(Object.fromEntries(Object.entries(e.roiAssumptions ?? {}).map(([k, v]) => [k, v == null ? "" : String(v)])));
    setOutcome(Object.fromEntries(Object.entries(e.outcome ?? {}).map(([k, v]) => [k, v == null ? "" : String(v)])));
    setFacts({
      name: e.name,
      startDate: e.startDate ?? "",
      endDate: e.endDate ?? "",
      city: e.city ?? "",
      state: e.state ?? "",
      venue: e.venue ?? "",
      organizer: e.organizer ?? "",
      officialUrl: e.officialUrl ?? "",
      registrationUrl: e.registrationUrl ?? "",
      registrationDeadline: e.registrationDeadline ?? "",
      ticketPrice: e.ticketPrice == null ? "" : String(e.ticketPrice),
      exhibitionPrice: e.exhibitionPrice == null ? "" : String(e.exhibitionPrice),
      sponsorshipPrice: e.sponsorshipPrice == null ? "" : String(e.sponsorshipPrice),
    });
  }, [e]);

  async function act(key: string, fn: () => Promise<unknown>, ok?: string) {
    setBusy(key);
    setMsg(null);
    try {
      await fn();
      if (ok) setMsg({ tone: "success", text: ok });
      reload();
    } catch (err) {
      setMsg({ tone: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  if (error) return <ExpoShell title="Event">{<Banner>{error}</Banner>}</ExpoShell>;
  if (!data || !e) return <ExpoShell title="Event"><EmptyState>Loading…</EmptyState></ExpoShell>;

  // ---- cost estimate (blueprint §11): quoted prices from the event, travel/hotel/staff from assumptions ----
  const ca = data.config.costAssumptions;
  const days = e.startDate && e.endDate ? Math.max(1, (Date.parse(e.endDate) - Date.parse(e.startDate)) / 86400000 + 1) : 1;
  const people = num(costs.people) ?? ca.people;
  const localEvent = !!e.city && ca.originCity && e.city.toLowerCase() === ca.originCity.toLowerCase();
  // Quoted prices count only when they're in rupees; another currency is shown but not added up.
  const rupees = !e.currency || e.currency.toUpperCase() === "INR";
  const quoted = rupees ? (e.exhibitionPrice != null ? e.exhibitionPrice : e.ticketPrice != null ? e.ticketPrice * people : null) : null;
  // Travel, hotel and staff are estimated only once their assumptions are set in Settings.
  const assumptionsSet = Boolean(ca.originCity) && (ca.travelPerPersonInr > 0 || ca.hotelPerNightInr > 0 || ca.staffPerDayInr > 0);
  const est: Record<string, number | null> = {
    participation: num(costs.participationFee) ?? quoted,
    travel: num(costs.travel) ?? (assumptionsSet ? (localEvent ? 0 : ca.travelPerPersonInr * people) : null),
    hotel: num(costs.hotel) ?? (assumptionsSet ? (localEvent ? 0 : ca.hotelPerNightInr * days * people) : null),
    staff: num(costs.staff) ?? (assumptionsSet ? ca.staffPerDayInr * days * people : null),
    collateral: num(costs.collateral) ?? 0,
    other: num(costs.other) ?? 0,
  };
  const unknownParts = Object.entries(est).filter(([, v]) => v == null).map(([k]) => k);
  const totalCost = Object.values(est).reduce<number>((a, b) => a + (b ?? 0), 0);
  const leads = num(roi.expectedLeads);
  const conv = num(roi.conversionPct);
  const value = num(roi.avgClientValueInr);
  const scenario = (m: number) => (leads != null && conv != null && value != null ? leads * m * (conv / 100) * value : null);

  const report = e.report;

  return (
    <ExpoShell
      title={e.name}
      description={`${fmtRange(e.startDate, e.endDate, e.dateTextOriginal)} · ${[e.venue, e.city, e.state].filter(Boolean).join(", ") || "Location unknown"}`}
      actions={
        <>
          <Button busy={busy === "rescore"} onClick={() => act("rescore", () => api.post(`/api/expo/events/${id}/rescore`), "Rescored.")} title="Uses AI (about ₹3)">
            Rescore
          </Button>
          <Button busy={busy === "report"} onClick={() => act("report", () => api.post(`/api/expo/events/${id}/report`), "Brief written.")} title="Uses AI (about ₹4)">
            {report ? "Rewrite brief" : "Write brief"}
          </Button>
        </>
      }
    >
      {msg && <Banner tone={msg.tone}>{msg.text}</Banner>}

      {data.duplicateOf && (
        <div className="mb-6 rounded-md border border-gold-500/40 bg-gold-100 px-4 py-3 text-sm text-ink-800">
          This may be the same event as{" "}
          <Link href={`/expo/events/${data.duplicateOf.id}`} className="font-medium underline">
            {data.duplicateOf.name}
          </Link>{" "}
          ({fmtDate(data.duplicateOf.startDate)}, {data.duplicateOf.city ?? "—"}).
          <span className="ml-3 inline-flex gap-2">
            <Button
              busy={busy === "merge"}
              onClick={() =>
                act("merge", async () => {
                  const r = await api.post<{ mergedInto: string }>(`/api/expo/events/${id}/duplicate`, { action: "merge" });
                  router.replace(`/expo/events/${r.mergedInto}`);
                })
              }
            >
              Merge into it
            </Button>
            <Button variant="ghost" busy={busy === "notdup"} onClick={() => act("notdup", () => api.post(`/api/expo/events/${id}/duplicate`, { action: "not_duplicate" }), "Kept as a separate event.")}>
              Not a duplicate
            </Button>
          </span>
        </div>
      )}

      <div className="mb-8 flex flex-wrap items-center gap-3 text-sm">
        <VerificationBadge status={e.verificationStatus} />
        <PriorityPill priority={e.priority} />
        <span className="text-ink-500">Overall</span>
        <span className="text-xl">
          <ScoreCell score={e.overallScore} />
        </span>
        {e.scores && <span className="text-xs text-ink-400">confidence {Math.round(e.scores.confidence <= 1 ? e.scores.confidence * 100 : e.scores.confidence)}%</span>}
        <span className="text-ink-300">|</span>
        <span className="text-ink-600">{PIPELINE_LABELS[e.pipelineStatus]}</span>
        {e.categories.map((c) => (
          <span key={c} className="rounded bg-cream-100 px-1.5 py-0.5 text-[11px] text-ink-700">
            {CATEGORY_LABELS[c] ?? c}
          </span>
        ))}
      </div>

      <div className="grid gap-8 xl:grid-cols-[1fr_320px]">
        <div className="min-w-0 space-y-8">
          {/* Recommendation */}
          {e.recommendation && (
            <Section title="Recommendation">
              <p className="text-base font-medium text-ink-950">{e.recommendation.verdict}</p>
              <p className="mt-1 text-sm text-ink-600">
                For <b>{realProducts(e.recommendation.products).join(", ") || "no clear product yet"}</b> · take part as <b>{e.recommendation.participation.join(", ") || "—"}</b>
              </p>
              <p className="mt-2 text-sm text-ink-700">Next: {e.recommendation.nextAction}</p>
              {e.recommendation.needsResearch && <p className="mt-2 text-xs text-gold-600">Needs more research before deciding.</p>}
              <div className="mt-3 grid gap-4 md:grid-cols-2">
                {!!e.recommendation.risks.length && (
                  <div>
                    <p className="section-label mb-1">Risks</p>
                    <ul className="list-disc pl-4 text-xs text-ink-600">
                      {e.recommendation.risks.map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {!!e.recommendation.researchGaps.length && (
                  <div>
                    <p className="section-label mb-1">What we don&apos;t know yet</p>
                    <ul className="list-disc pl-4 text-xs text-ink-600">
                      {e.recommendation.researchGaps.map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </Section>
          )}

          {/* Scores */}
          {e.scores ? (
            <Section title="Scores">
              <div className="grid gap-3 lg:grid-cols-3">
                <ScoreCard product="equity" s={e.scores.equity} />
                <ScoreCard product="aif" s={e.scores.aif} />
                <ScoreCard product="distribution" s={e.scores.distribution} />
              </div>
              {!!e.scores.audience.length && (
                <div className="mt-4">
                  <p className="section-label mb-1">Audience</p>
                  <ul className="flex flex-wrap gap-1.5">
                    {e.scores.audience.map((a) => (
                      <li key={a.segment} title={a.evidence} className={`rounded px-1.5 py-0.5 text-[11px] ${a.basis === "explicit" ? "bg-olive-100 text-olive-600" : "bg-ink-100 text-ink-500"}`}>
                        {a.segment}
                        {a.basis === "inferred" && " (inferred)"}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <p className="mt-3 text-xs text-ink-400">Hover a line to see the evidence. “Inferred” means the source didn&apos;t say it directly.</p>
            </Section>
          ) : (
            <Section title="Scores">
              <EmptyState>Not scored yet. Use Rescore above.</EmptyState>
            </Section>
          )}

          {/* AI brief */}
          {report && (
            <Section title="Decision brief">
              <div className="space-y-4 text-sm text-ink-700">
                <p className="text-base font-medium text-ink-950">{report.executive_verdict}</p>
                <p>{report.summary}</p>
                {[
                  ["Audience", report.audience],
                  ["Equity basket", report.equity_basket],
                  ["AIF", report.aif],
                  ["Distribution", report.distribution],
                  ["How to take part", report.participation],
                ].map(([h, t]) => (
                  <div key={h}>
                    <p className="section-label mb-1">{h}</p>
                    <p>{t}</p>
                  </div>
                ))}
                <div className="grid gap-4 md:grid-cols-2">
                  <div>
                    <p className="section-label mb-1">Reasons to attend</p>
                    <ul className="list-disc pl-4">{report.reasons_to_attend.map((r) => <li key={r}>{r}</li>)}</ul>
                  </div>
                  <div>
                    <p className="section-label mb-1">Reasons to skip</p>
                    <ul className="list-disc pl-4">{report.reasons_to_skip.map((r) => <li key={r}>{r}</li>)}</ul>
                  </div>
                </div>
                <div>
                  <p className="section-label mb-1">Scenarios</p>
                  <ul className="space-y-1">
                    <li><b>Conservative:</b> {report.scenarios.conservative}</li>
                    <li><b>Moderate:</b> {report.scenarios.moderate}</li>
                    <li><b>Aggressive:</b> {report.scenarios.aggressive}</li>
                  </ul>
                </div>
                <div>
                  <p className="section-label mb-1">Action plan</p>
                  <ol className="list-decimal pl-4">{report.action_plan.map((r) => <li key={r}>{r}</li>)}</ol>
                </div>
                {!!report.risks_and_gaps.length && (
                  <div>
                    <p className="section-label mb-1">Risks and gaps</p>
                    <ul className="list-disc pl-4">{report.risks_and_gaps.map((r) => <li key={r}>{r}</li>)}</ul>
                  </div>
                )}
                {!!report.verified_facts.length && (
                  <div>
                    <p className="section-label mb-1">Verified facts</p>
                    <ul className="space-y-0.5 text-xs">
                      {report.verified_facts.map((f) => (
                        <li key={f.fact}>
                          {f.fact}{" "}
                          <a href={f.source_url} target="_blank" rel="noopener noreferrer" className="text-navy-500 underline">
                            source
                          </a>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {report.generatedAt && <p className="text-xs text-ink-400">Written {fmtWhen(report.generatedAt)}. AI output — check the sources before committing money.</p>}
              </div>
            </Section>
          )}

          {/* Facts */}
          <Section
            title="Event facts"
            action={
              <Button variant="ghost" onClick={() => setEditing(!editing)}>
                {editing ? "Cancel" : "Correct facts"}
              </Button>
            }
          >
            {editing ? (
              <form
                className="grid gap-3 md:grid-cols-2"
                onSubmit={(ev) => {
                  ev.preventDefault();
                  const payload: Record<string, string | number | null> = {};
                  for (const [k, v] of Object.entries(facts)) payload[k] = /Price$/.test(k) ? (v.trim() ? Number(v) : null) : v.trim() || null;
                  act("facts", () => api.patch(`/api/expo/events/${id}`, { facts: payload }), "Saved. Changes are logged in the history.").then(() => setEditing(false));
                }}
              >
                {Object.keys(facts).map((k) => (
                  <Field key={k} label={humanKey(k.replace(/([A-Z])/g, "_$1").toLowerCase())}>
                    <input
                      className="field-input"
                      type={/Date|Deadline/.test(k) ? "date" : /Price$/.test(k) ? "number" : "text"}
                      value={facts[k]}
                      onChange={(ev) => setFacts((f) => ({ ...f, [k]: ev.target.value }))}
                    />
                  </Field>
                ))}
                <div className="md:col-span-2">
                  <Button variant="primary" type="submit" busy={busy === "facts"}>
                    Save corrections
                  </Button>
                </div>
              </form>
            ) : (
              <dl className="grid gap-x-6 gap-y-2 text-[13px] md:grid-cols-2">
                {[
                  ["Organizer", e.organizer],
                  ["Dates", fmtRange(e.startDate, e.endDate, e.dateTextOriginal)],
                  ["Venue", e.venue],
                  ["City / state", [e.city, e.state].filter(Boolean).join(", ")],
                  ["Registration deadline", e.registrationDeadline ? fmtDate(e.registrationDeadline) : null],
                  ["Expected attendance", e.expectedAttendance?.toLocaleString("en-IN")],
                  ["Ticket", e.ticketPrice != null ? money(e.ticketPrice, e.currency) : null],
                  ["Exhibition", e.exhibitionPrice != null ? money(e.exhibitionPrice, e.currency) : null],
                  ["Sponsorship", e.sponsorshipPrice != null ? money(e.sponsorshipPrice, e.currency) : null],
                  ["Status", e.eventStatus],
                ].map(([k, v]) => (
                  <div key={k as string} className="flex gap-3">
                    <dt className="w-40 shrink-0 text-ink-400">{k}</dt>
                    <dd className="text-ink-800">{v || <span className="text-ink-300">Unknown</span>}</dd>
                  </div>
                ))}
                <div className="flex flex-wrap gap-3 md:col-span-2">
                  {[
                    ["Official site", e.officialUrl],
                    ["Register", e.registrationUrl],
                    ["Exhibit", e.exhibitorUrl],
                    ["Sponsor", e.sponsorshipUrl],
                    ["Speak", e.speakingUrl],
                  ]
                    .filter(([, u]) => u)
                    .map(([k, u]) => (
                      <a key={k} href={u!} target="_blank" rel="noopener noreferrer" className="text-xs text-navy-500 underline">
                        {k} ↗
                      </a>
                    ))}
                </div>
                {e.description && <p className="mt-2 text-ink-600 md:col-span-2">{e.description}</p>}
                {!!e.missingFields.length && <p className="text-xs text-ink-400 md:col-span-2">Missing: {e.missingFields.join(", ")}</p>}
                {!!e.conflicts.length && <p className="text-xs text-red-600 md:col-span-2">Sources disagree: {e.conflicts.join("; ")}</p>}
              </dl>
            )}
          </Section>

          {/* Sources */}
          <Section title={`Sources (${data.sources.length})`}>
            <ul className="divide-y divide-ink-100 text-[13px]">
              {data.sources.map((s) => (
                <li key={s.id} className="py-2">
                  <div className="flex items-center gap-2">
                    {s.officialFlag && <span className="rounded bg-olive-100 px-1 text-[10px] font-medium text-olive-600">Official</span>}
                    {!s.officialFlag && <span className="text-[11px] text-ink-400">{s.sourceType}</span>}
                    <a href={s.url} target="_blank" rel="noopener noreferrer" className="truncate text-navy-500 hover:underline">
                      {s.sourceName ?? s.url}
                    </a>
                    <span className="ml-auto shrink-0 text-xs text-ink-400">{fmtWhen(s.fetchedAt)}</span>
                  </div>
                  {s.evidenceSnippet && <p className="mt-0.5 line-clamp-2 text-xs text-ink-500">“{s.evidenceSnippet}”</p>}
                </li>
              ))}
            </ul>
          </Section>

          {/* Costs & ROI */}
          <Section title="Costs and return">
            <p className="mb-3 text-xs text-ink-500">
              Blank fields use the event&apos;s quoted rupee price and the travel/hotel/staff assumptions in Settings
              {ca.originCity ? ` (from ${ca.originCity})` : ""}. Type a number to override.
              {!rupees && e.ticketPrice != null && ` The quoted price is in ${e.currency} (${money(e.ticketPrice, e.currency)}), so it isn't counted — enter the rupee cost if you know it.`}
              {!assumptionsSet && " Travel, hotel and staff aren't estimated until their assumptions are set in Expo → Settings."}
            </p>
            <div className="grid gap-3 md:grid-cols-4">
              {(
                [
                  ["people", "People going", people],
                  ["participationFee", "Ticket / stall / sponsorship", est.participation],
                  ["travel", "Travel", est.travel],
                  ["hotel", "Hotel", est.hotel],
                  ["staff", "Staff time", est.staff],
                  ["collateral", "Collateral & branding", est.collateral],
                  ["other", "Other", est.other],
                ] as const
              ).map(([k, label, v]) => (
                <Field key={k} label={label} hint={costs[k] ? "entered" : v == null ? "not known yet" : `est. ${k === "people" ? v : inr(v)}`}>
                  <input className="field-input" type="number" min={0} value={costs[k] ?? ""} placeholder={v == null ? "?" : String(Math.round(v))} onChange={(ev) => setCosts((c) => ({ ...c, [k]: ev.target.value }))} />
                </Field>
              ))}
              <div className="flex flex-col justify-end">
                <p className="text-[11px] uppercase tracking-wider text-ink-400">{unknownParts.length ? "Known so far" : "Total"}</p>
                <p className="text-xl font-semibold text-ink-950">{inr(totalCost)}</p>
                {!!unknownParts.length && <p className="text-xs text-gold-600">+ {unknownParts.length} cost{unknownParts.length > 1 ? "s" : ""} not known</p>}
              </div>
            </div>
            <div className="mt-4 grid gap-3 md:grid-cols-4">
              <Field label="Expected leads (moderate)">
                <input className="field-input" type="number" min={0} value={roi.expectedLeads ?? ""} onChange={(ev) => setRoi((r) => ({ ...r, expectedLeads: ev.target.value }))} />
              </Field>
              <Field label="Conversion %">
                <input className="field-input" type="number" min={0} max={100} value={roi.conversionPct ?? ""} onChange={(ev) => setRoi((r) => ({ ...r, conversionPct: ev.target.value }))} />
              </Field>
              <Field label="Avg value per client ₹">
                <input className="field-input" type="number" min={0} value={roi.avgClientValueInr ?? ""} onChange={(ev) => setRoi((r) => ({ ...r, avgClientValueInr: ev.target.value }))} />
              </Field>
              <div className="flex items-end">
                <Button
                  busy={busy === "costs"}
                  onClick={() =>
                    act(
                      "costs",
                      () =>
                        api.patch(`/api/expo/events/${id}`, {
                          costs: Object.fromEntries(Object.entries(costs).map(([k, v]) => [k, num(v)])),
                          roiAssumptions: Object.fromEntries(Object.entries(roi).map(([k, v]) => [k, num(v)])),
                        }),
                      "Saved.",
                    )
                  }
                >
                  Save costs & assumptions
                </Button>
              </div>
            </div>
            {scenario(1) != null && (
              <div className="mt-4 grid grid-cols-3 gap-3 text-center text-sm">
                {(
                  [
                    ["Conservative", 0.5],
                    ["Moderate", 1],
                    ["Aggressive", 1.5],
                  ] as const
                ).map(([label, m]) => {
                  const v = scenario(m)!;
                  return (
                    <div key={label} className="card px-3 py-2">
                      <p className="text-[11px] uppercase tracking-wider text-ink-400">{label}</p>
                      <p className="font-semibold text-ink-900">{inr(v)}</p>
                      <p className={`text-xs ${v >= totalCost ? "text-olive-600" : "text-red-600"}`}>{totalCost ? `${(v / totalCost).toFixed(1)}× cost` : ""}</p>
                    </div>
                  );
                })}
              </div>
            )}
          </Section>

          {/* Outcome (post-event) */}
          {["ATTENDED", "FOLLOW_UP", "BOOKED"].includes(e.pipelineStatus) || e.outcome ? (
            <Section title="Outcome (after the event)">
              <div className="grid gap-3 md:grid-cols-4">
                {(
                  [
                    ["leads", "Leads collected", "number"],
                    ["qualifiedLeads", "Qualified leads", "number"],
                    ["meetings", "Meetings booked", "number"],
                    ["partnerships", "Partnerships", "number"],
                    ["actualCost", "Actual cost ₹", "number"],
                    ["rating", "Rating (1–5)", "number"],
                  ] as const
                ).map(([k, label, type]) => (
                  <Field key={k} label={label}>
                    <input className="field-input" type={type} value={outcome[k] ?? ""} onChange={(ev) => setOutcome((o) => ({ ...o, [k]: ev.target.value }))} />
                  </Field>
                ))}
                <Field label="Attend again?">
                  <select className="field-input" value={outcome.attendAgain ?? ""} onChange={(ev) => setOutcome((o) => ({ ...o, attendAgain: ev.target.value }))}>
                    <option value="">—</option>
                    <option value="true">Yes</option>
                    <option value="false">No</option>
                  </select>
                </Field>
              </div>
              <div className="mt-3">
                <Field label="What we learned">
                  <textarea className="field-input" rows={2} value={outcome.learnings ?? ""} onChange={(ev) => setOutcome((o) => ({ ...o, learnings: ev.target.value }))} />
                </Field>
              </div>
              <Button
                className="mt-3"
                busy={busy === "outcome"}
                onClick={() =>
                  act(
                    "outcome",
                    () =>
                      api.patch(`/api/expo/events/${id}`, {
                        outcome: Object.fromEntries(
                          Object.entries(outcome).map(([k, v]) => [k, k === "attendAgain" ? (v === "" ? null : v === "true") : k === "learnings" ? v || null : num(v)]),
                        ),
                      }),
                    "Outcome saved — it feeds the Learning view in the pipeline.",
                  )
                }
              >
                Save outcome
              </Button>
            </Section>
          ) : null}

          {/* History */}
          <Section title="History">
            {data.updates.length ? (
              <ul className="divide-y divide-ink-100 text-[13px]">
                {data.updates.map((u) => (
                  <li key={u.id} className="flex gap-3 py-1.5">
                    <span className="w-28 shrink-0 text-xs text-ink-400">{fmtWhen(u.detectedAt)}</span>
                    <span className="text-ink-700">
                      <b>{u.field}</b>
                      {u.changeType !== "new_source" && (
                        <>
                          : <span className="text-ink-400 line-through">{u.oldValue ?? "—"}</span> → {u.newValue ?? "—"}
                        </>
                      )}
                      {u.changeType === "new_source" && <span className="text-ink-500"> — new source found</span>}
                      {u.needsReview && <span className="ml-2 rounded bg-gold-100 px-1 text-[10px] text-gold-600">review</span>}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState>No changes recorded.</EmptyState>
            )}
            {!!data.editions.length && (
              <>
                <p className="section-label mb-1 mt-4">Other editions</p>
                <ul className="text-[13px]">
                  {data.editions.map((ed) => (
                    <li key={ed.id}>
                      <Link href={`/expo/events/${ed.id}`} className="text-navy-500 hover:underline">
                        {ed.name}
                      </Link>{" "}
                      <span className="text-ink-400">
                        {fmtDate(ed.startDate)} · {ed.city ?? "—"}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Section>
        </div>

        {/* Right column: decision, actions, notes */}
        <div className="space-y-6">
          <div className="card px-4 py-4">
            <p className="section-label mb-3">Decision</p>
            <div className="space-y-3">
              <Field label="Stage">
                <select className="field-input" value={decision || e.pipelineStatus} onChange={(ev) => setDecision(ev.target.value)}>
                  {Object.entries(PIPELINE_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Owner">
                <select className="field-input" value={ownerId} onChange={(ev) => setOwnerId(ev.target.value)}>
                  <option value="">— none —</option>
                  {data.owners.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name ?? o.email}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Next action">
                <input className="field-input" value={nextAction} onChange={(ev) => setNextAction(ev.target.value)} placeholder="e.g. Email organizer for stall rates" />
              </Field>
              <Field label="Due">
                <input className="field-input" type="date" value={nextDue} onChange={(ev) => setNextDue(ev.target.value)} />
              </Field>
              {["REJECTED", "NOT_RELEVANT"].includes(decision || e.pipelineStatus) && (
                <Field label="Reason (required)" hint="Kept so future scoring can learn from it.">
                  <textarea className="field-input" rows={2} value={reason} onChange={(ev) => setReason(ev.target.value)} />
                </Field>
              )}
              <Button
                variant="primary"
                busy={busy === "decide"}
                onClick={() =>
                  act(
                    "decide",
                    () =>
                      api.patch(`/api/expo/events/${id}`, {
                        pipelineStatus: decision || e.pipelineStatus,
                        ownerId: ownerId || null,
                        nextAction: nextAction || null,
                        nextActionDue: nextDue || null,
                        rejectionReason: reason || null,
                      }),
                    "Saved.",
                  )
                }
              >
                Save
              </Button>
            </div>
          </div>

          <div className="card px-4 py-4">
            <p className="section-label mb-3">Action items</p>
            <ul className="mb-3 space-y-1.5 text-[13px]">
              {data.actions.map((a) => (
                <li key={a.id} className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={a.status === "DONE"}
                    onChange={() => act(`a${a.id}`, () => api.patch(`/api/expo/actions/${a.id}`, { status: a.status === "DONE" ? "OPEN" : "DONE" }))}
                  />
                  <span className={a.status === "DONE" ? "text-ink-400 line-through" : "text-ink-800"}>
                    {a.actionType}
                    <span className="block text-xs text-ink-400">
                      {data.owners.find((o) => o.id === a.ownerId)?.name ?? ""}
                      {a.dueDate && ` · due ${fmtDate(a.dueDate)}`}
                    </span>
                  </span>
                </li>
              ))}
              {!data.actions.length && <li className="text-xs text-ink-400">None yet.</li>}
            </ul>
            <form
              className="space-y-2"
              onSubmit={(ev) => {
                ev.preventDefault();
                if (!actionText.trim()) return;
                act("action", () => api.post(`/api/expo/events/${id}/actions`, { actionType: actionText, ownerId: actionOwner || null, dueDate: actionDue || null })).then(() => {
                  setActionText("");
                  setActionDue("");
                });
              }}
            >
              <input className="field-input" placeholder="New action" value={actionText} onChange={(ev) => setActionText(ev.target.value)} />
              <div className="flex gap-2">
                <select className="field-input" value={actionOwner} onChange={(ev) => setActionOwner(ev.target.value)}>
                  <option value="">Owner</option>
                  {data.owners.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name ?? o.email}
                    </option>
                  ))}
                </select>
                <input className="field-input" type="date" value={actionDue} onChange={(ev) => setActionDue(ev.target.value)} />
              </div>
              <Button type="submit" busy={busy === "action"}>
                Add action
              </Button>
            </form>
          </div>

          <div className="card px-4 py-4">
            <p className="section-label mb-3">Notes</p>
            <form
              className="mb-3 space-y-2"
              onSubmit={(ev) => {
                ev.preventDefault();
                if (!note.trim()) return;
                act("note", () => api.post(`/api/expo/events/${id}/notes`, { note })).then(() => setNote(""));
              }}
            >
              <textarea className="field-input" rows={2} value={note} onChange={(ev) => setNote(ev.target.value)} placeholder="Add a note for the team" />
              <Button type="submit" busy={busy === "note"}>
                Add note
              </Button>
            </form>
            <ul className="space-y-3 text-[13px]">
              {data.notes.map((n) => (
                <li key={n.id}>
                  <p className="whitespace-pre-wrap text-ink-800">{n.note}</p>
                  <p className="text-xs text-ink-400">
                    {n.userName ?? "—"} · {fmtWhen(n.createdAt)}
                  </p>
                </li>
              ))}
            </ul>
          </div>

          <p className="px-1 text-xs text-ink-400">
            First found {fmtWhen(e.firstDiscoveredAt)} · last seen {fmtWhen(e.lastSeenAt)}
            {e.lastScoredAt && ` · scored ${fmtWhen(e.lastScoredAt)}`}
          </p>
        </div>
      </div>
    </ExpoShell>
  );
}

export default function EventDetailPage() {
  return (
    <Suspense>
      <EventDetail />
    </Suspense>
  );
}
