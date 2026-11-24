"use client";

import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/apiClient";
import { Banner, EmptyState, Section } from "@/components/ui";
import { ExpoShell, PIPELINE_LABELS, ScoreCell, fmtDate, useLoad } from "@/components/expo";
import type { ExpoRecommendation } from "@/lib/expoTypes";

interface PipeEvent {
  id: string;
  name: string;
  startDate: string | null;
  city: string | null;
  pipelineStatus: string;
  overallScore: number | null;
  ownerName: string | null;
  nextAction: string | null;
  nextActionDue: string | null;
  recommendation: ExpoRecommendation | null;
}
interface Learning {
  outcomes: { id: string; name: string; startDate: string | null; overallScore: number | null; recommendation: ExpoRecommendation | null; outcome: Record<string, number | string | boolean | null> }[];
  rejected: { id: string; name: string; overallScore: number | null; rejectionReason: string | null }[];
}

// Active stages shown as columns; closed ones grouped below.
const ACTIVE = ["ANALYZED", "SHORTLISTED", "ORGANIZER_CONTACTED", "PROPOSAL_RECEIVED", "APPROVED", "BOOKED", "ATTENDED", "FOLLOW_UP"];
const CLOSED = ["REJECTED", "NOT_RELEVANT", "CANCELLED", "POSTPONED", "ARCHIVED"];

export default function PipelinePage() {
  const { data, error, reload } = useLoad<{ events: PipeEvent[] }>("/api/expo/pipeline");
  const learning = useLoad<Learning>("/api/expo/learning");
  const [msg, setMsg] = useState<string | null>(null);
  const today = new Date().toISOString().slice(0, 10);

  async function move(id: string, status: string) {
    setMsg(null);
    if (status === "REJECTED" || status === "NOT_RELEVANT" || status === "SHORTLISTED") {
      // These need a reason or an owner — done on the event page.
      window.location.href = `/expo/events/${id}?decide=${status}`;
      return;
    }
    try {
      await api.patch(`/api/expo/events/${id}`, { pipelineStatus: status });
      reload();
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  const col = (s: string) => (data?.events ?? []).filter((e) => e.pipelineStatus === s);

  return (
    <ExpoShell title="Event Pipeline" description="From analysed to booked to follow-up. Every shortlisted event has an owner and a next action.">
      {(error || msg) && <Banner>{error ?? msg}</Banner>}
      {!data ? (
        <EmptyState>Loading…</EmptyState>
      ) : (
        <div className="space-y-8">
          <div className="flex gap-3 overflow-x-auto pb-2">
            {ACTIVE.map((s) => (
              <div key={s} className="w-60 shrink-0">
                <p className="section-label mb-2">
                  {PIPELINE_LABELS[s]} <span className="text-ink-300">{col(s).length}</span>
                </p>
                <div className="space-y-2">
                  {col(s).map((e) => (
                    <div key={e.id} className="card px-3 py-2.5 text-[13px]">
                      <div className="flex justify-between gap-2">
                        <Link href={`/expo/events/${e.id}`} className="font-medium text-ink-950 hover:underline">
                          {e.name}
                        </Link>
                        <ScoreCell score={e.overallScore} />
                      </div>
                      <p className="mt-0.5 text-xs text-ink-500">
                        {fmtDate(e.startDate)} · {e.city ?? "—"}
                      </p>
                      {e.ownerName && <p className="mt-1 text-xs text-ink-600">Owner: {e.ownerName}</p>}
                      {e.nextAction && (
                        <p className={`mt-0.5 text-xs ${e.nextActionDue && e.nextActionDue < today ? "text-red-600" : "text-ink-500"}`}>
                          Next: {e.nextAction}
                          {e.nextActionDue && ` (by ${fmtDate(e.nextActionDue)})`}
                        </p>
                      )}
                      <select className="field-input mt-2 py-1 text-xs" value={s} onChange={(ev) => move(e.id, ev.target.value)}>
                        {[...ACTIVE, ...CLOSED].map((x) => (
                          <option key={x} value={x}>
                            Move to: {PIPELINE_LABELS[x]}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                  {!col(s).length && <p className="rounded border border-dashed border-ink-150 px-3 py-4 text-center text-xs text-ink-300">Empty</p>}
                </div>
              </div>
            ))}
          </div>

          <Section title="Closed">
            {CLOSED.some((s) => col(s).length) ? (
              <ul className="divide-y divide-ink-100 text-[13px]">
                {CLOSED.flatMap((s) => col(s)).map((e) => (
                  <li key={e.id} className="flex justify-between gap-4 py-2">
                    <Link href={`/expo/events/${e.id}`} className="text-ink-800 hover:underline">
                      {e.name}
                    </Link>
                    <span className="text-xs text-ink-500">{PIPELINE_LABELS[e.pipelineStatus]}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState>Nothing closed yet.</EmptyState>
            )}
          </Section>

          <Section title="Learning: outcomes vs what the AI recommended">
            {learning.data?.outcomes.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-ink-150 text-[11px] uppercase tracking-wider text-ink-400">
                      <th className="py-2 pr-3 font-medium">Event</th>
                      <th className="py-2 pr-3 text-right font-medium">AI score</th>
                      <th className="py-2 pr-3 font-medium">AI said</th>
                      <th className="py-2 pr-3 text-right font-medium">Leads</th>
                      <th className="py-2 pr-3 text-right font-medium">Qualified</th>
                      <th className="py-2 pr-3 text-right font-medium">Cost</th>
                      <th className="py-2 pr-3 text-right font-medium">Rating</th>
                      <th className="py-2 font-medium">Again?</th>
                    </tr>
                  </thead>
                  <tbody>
                    {learning.data.outcomes.map((o) => (
                      <tr key={o.id} className="border-b border-ink-100 last:border-0">
                        <td className="py-2 pr-3">
                          <Link href={`/expo/events/${o.id}`} className="hover:underline">
                            {o.name}
                          </Link>
                        </td>
                        <td className="py-2 pr-3 text-right">
                          <ScoreCell score={o.overallScore} />
                        </td>
                        <td className="py-2 pr-3 text-xs text-ink-500">{o.recommendation?.verdict ?? "—"}</td>
                        <td className="py-2 pr-3 text-right">{String(o.outcome.leads ?? "—")}</td>
                        <td className="py-2 pr-3 text-right">{String(o.outcome.qualifiedLeads ?? "—")}</td>
                        <td className="py-2 pr-3 text-right">{o.outcome.actualCost != null ? `₹${Number(o.outcome.actualCost).toLocaleString("en-IN")}` : "—"}</td>
                        <td className="py-2 pr-3 text-right">{String(o.outcome.rating ?? "—")}</td>
                        <td className="py-2">{o.outcome.attendAgain == null ? "—" : o.outcome.attendAgain ? "Yes" : "No"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState>After an event, record its outcome on the event page (leads, cost, rating). It shows here next to what the AI predicted.</EmptyState>
            )}
            {!!learning.data?.rejected.length && (
              <>
                <p className="section-label mb-2 mt-6">Recently rejected, with reasons</p>
                <ul className="divide-y divide-ink-100 text-[13px]">
                  {learning.data.rejected.map((r) => (
                    <li key={r.id} className="flex gap-3 py-2">
                      <ScoreCell score={r.overallScore} />
                      <Link href={`/expo/events/${r.id}`} className="text-ink-800 hover:underline">
                        {r.name}
                      </Link>
                      <span className="text-ink-500">— {r.rejectionReason ?? "no reason"}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Section>
        </div>
      )}
    </ExpoShell>
  );
}
