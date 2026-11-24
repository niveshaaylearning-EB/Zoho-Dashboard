"use client";

import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/apiClient";
import { Banner, Button, EmptyState, Section } from "@/components/ui";
import { EventTable, ExpoShell, RunningNotice, fmtWhen, inr, useLoad } from "@/components/expo";
import type { ExpoEvent, ExpoNotification, ExpoRun } from "@/lib/expoTypes";

interface Radar {
  discovered: ExpoEvent[];
  changes: { id: string; eventId: string; name: string; field: string; oldValue: string | null; newValue: string | null; changeType: string; needsReview: boolean; detectedAt: string; sourceUrl: string | null }[];
  alerts: ExpoNotification[];
  runs: ExpoRun[];
  lastSuccessfulRun: ExpoRun | null;
  running: string | null;
}

export default function RadarPage() {
  const { data, error, reload } = useLoad<Radar>("/api/expo/radar");
  const [busy, setBusy] = useState(false);
  const unread = data?.alerts.filter((a) => !a.readAt).length ?? 0;

  async function markAllRead() {
    setBusy(true);
    try {
      await api.post("/api/expo/notifications/read", {});
      reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <ExpoShell title="AI Event Radar" description="What the system found or noticed recently: new events, changed dates or venues, alerts, and recent runs.">
      {error && <Banner>{error}</Banner>}
      <RunningNotice running={data?.running} />
      {!data ? (
        <EmptyState>Loading…</EmptyState>
      ) : (
        <div className="space-y-8">
          <Section
            title={`Alerts${unread ? ` (${unread} unread)` : ""}`}
            action={
              unread > 0 && (
                <Button variant="ghost" busy={busy} onClick={markAllRead}>
                  Mark all read
                </Button>
              )
            }
          >
            {data.alerts.length ? (
              <ul className="divide-y divide-ink-100">
                {data.alerts.map((a) => (
                  <li key={a.id} className={`flex gap-3 py-2.5 text-[13px] ${a.readAt ? "text-ink-500" : "text-ink-900"}`}>
                    <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${a.readAt ? "bg-transparent" : "bg-accent-500"}`} />
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">
                        {a.eventId ? (
                          <Link href={`/expo/events/${a.eventId}`} className="hover:underline">
                            {a.title}
                          </Link>
                        ) : (
                          a.title
                        )}
                      </p>
                      <p className="text-xs text-ink-500">{a.body}</p>
                    </div>
                    <span className="shrink-0 text-xs text-ink-400">{fmtWhen(a.createdAt)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState>No alerts yet.</EmptyState>
            )}
          </Section>

          <Section title="Discovered in the last 14 days">
            {data.discovered.length ? <EventTable events={data.discovered} /> : <EmptyState>Nothing new in the last 14 days.</EmptyState>}
          </Section>

          <Section title="Changes detected (last 30 days)">
            {data.changes.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-ink-150 text-[11px] uppercase tracking-wider text-ink-400">
                      <th className="py-2 pr-3 font-medium">Event</th>
                      <th className="py-2 pr-3 font-medium">What changed</th>
                      <th className="py-2 pr-3 font-medium">Before</th>
                      <th className="py-2 pr-3 font-medium">After</th>
                      <th className="py-2 font-medium">When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.changes.map((c) => (
                      <tr key={c.id} className="border-b border-ink-100 align-top last:border-0">
                        <td className="py-2 pr-3">
                          <Link href={`/expo/events/${c.eventId}`} className="text-ink-900 hover:underline">
                            {c.name}
                          </Link>
                          {c.needsReview && <span className="ml-2 rounded bg-gold-100 px-1 text-[10px] font-medium text-gold-600">Review</span>}
                        </td>
                        <td className="py-2 pr-3 text-ink-600">{c.field}</td>
                        <td className="max-w-[200px] truncate py-2 pr-3 text-ink-400">{c.oldValue ?? "—"}</td>
                        <td className="max-w-[200px] truncate py-2 pr-3 text-ink-800">{c.newValue ?? "—"}</td>
                        <td className="whitespace-nowrap py-2 text-xs text-ink-400">{fmtWhen(c.detectedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState>No changes detected.</EmptyState>
            )}
          </Section>

          <Section title="Recent runs" action={<Link href="/expo/runs" className="text-xs text-ink-500 hover:text-ink-900">Sources & runs →</Link>}>
            {data.runs.length ? (
              <ul className="divide-y divide-ink-100 text-[13px]">
                {data.runs.map((r) => (
                  <li key={r.id} className="flex justify-between gap-4 py-2">
                    <span className="text-ink-800">
                      {r.runType.replace("_", " ")} · <span className="text-ink-500">{r.status.toLowerCase()}</span>
                    </span>
                    <span className="text-ink-500">
                      {r.newEventsCount} new · {r.updatedCount} updated · {inr(r.searchCostInr + r.aiCostInr)} · {fmtWhen(r.startedAt)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState>No runs yet.</EmptyState>
            )}
          </Section>
        </div>
      )}
    </ExpoShell>
  );
}
