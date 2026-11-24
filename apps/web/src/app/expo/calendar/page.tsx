"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Banner, Button, EmptyState } from "@/components/ui";
import { ExpoShell, fmtRange, priorityTone, useLoad } from "@/components/expo";

interface CalEvent {
  id: string;
  name: string;
  startDate: string | null;
  endDate: string | null;
  city: string | null;
  pipelineStatus: string;
  verificationStatus: string;
  overallScore: number | null;
  priority: string | null;
  registrationDeadline: string | null;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;

export default function CalendarPage() {
  const now = new Date();
  const [ym, setYm] = useState({ y: now.getFullYear(), m: now.getMonth() });
  const [view, setView] = useState<"month" | "list">("month");
  const daysInMonth = new Date(ym.y, ym.m + 1, 0).getDate();
  const from = iso(ym.y, ym.m, 1);
  const to = iso(ym.y, ym.m, daysInMonth);
  const { data, error } = useLoad<{ events: CalEvent[] }>(`/api/expo/calendar?from=${from}&to=${to}`);

  const byDay = useMemo(() => {
    const map = new Map<string, { e: CalEvent; kind: "event" | "deadline" }[]>();
    const add = (day: string, item: { e: CalEvent; kind: "event" | "deadline" }) => map.set(day, [...(map.get(day) ?? []), item]);
    for (const e of data?.events ?? []) {
      if (e.startDate) {
        const end = e.endDate && e.endDate > e.startDate ? e.endDate : e.startDate;
        for (let d = 1; d <= daysInMonth; d++) {
          const day = iso(ym.y, ym.m, d);
          if (day >= e.startDate && day <= end) add(day, { e, kind: "event" });
        }
      }
      if (e.registrationDeadline && e.registrationDeadline >= from && e.registrationDeadline <= to) add(e.registrationDeadline, { e, kind: "deadline" });
    }
    return map;
  }, [data, ym, daysInMonth, from, to]);

  const shift = (n: number) => setYm(({ y, m }) => ({ y: m + n < 0 ? y - 1 : m + n > 11 ? y + 1 : y, m: (m + n + 12) % 12 }));
  const firstWeekday = (new Date(ym.y, ym.m, 1).getDay() + 6) % 7; // Monday first
  const today = iso(now.getFullYear(), now.getMonth(), now.getDate());

  return (
    <ExpoShell
      title="Calendar"
      description="Event dates and registration deadlines by month."
      actions={
        <>
          <Button variant="ghost" onClick={() => setView(view === "month" ? "list" : "month")}>
            {view === "month" ? "List view" : "Month view"}
          </Button>
          <Button onClick={() => shift(-1)}>←</Button>
          <span className="w-36 text-center text-sm font-medium text-ink-900">
            {MONTHS[ym.m]} {ym.y}
          </span>
          <Button onClick={() => shift(1)}>→</Button>
        </>
      }
    >
      {error && <Banner>{error}</Banner>}
      {!data ? (
        <EmptyState>Loading…</EmptyState>
      ) : view === "list" ? (
        data.events.length ? (
          <ul className="card divide-y divide-ink-100 text-[13px]">
            {data.events.map((e) => (
              <li key={e.id} className="flex justify-between gap-4 px-4 py-2.5">
                <Link href={`/expo/events/${e.id}`} className="text-ink-900 hover:underline">
                  {e.name}
                </Link>
                <span className="shrink-0 text-ink-500">
                  {fmtRange(e.startDate, e.endDate)} · {e.city ?? "—"}
                  {e.registrationDeadline && ` · deadline ${e.registrationDeadline}`}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState>No events this month.</EmptyState>
        )
      ) : (
        <div className="card overflow-hidden">
          <div className="grid grid-cols-7 border-b border-ink-150 text-center text-[11px] uppercase tracking-wider text-ink-400">
            {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
              <div key={d} className="py-2">
                {d}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {Array.from({ length: firstWeekday }).map((_, i) => (
              <div key={`b${i}`} className="min-h-24 border-b border-r border-ink-100 bg-ink-50/50" />
            ))}
            {Array.from({ length: daysInMonth }).map((_, i) => {
              const day = iso(ym.y, ym.m, i + 1);
              const items = byDay.get(day) ?? [];
              return (
                <div key={day} className="min-h-24 border-b border-r border-ink-100 p-1.5">
                  <p className={`mb-1 text-xs ${day === today ? "font-semibold text-accent-500" : "text-ink-400"}`}>{i + 1}</p>
                  {items.slice(0, 4).map(({ e, kind }) => (
                    <Link
                      key={e.id + kind}
                      href={`/expo/events/${e.id}`}
                      title={`${e.name}${e.city ? ` — ${e.city}` : ""}`}
                      className={`mb-0.5 block truncate rounded px-1 py-0.5 text-[11px] ${kind === "deadline" ? "bg-gold-100 text-gold-600" : "bg-cream-100 text-ink-800"}`}
                    >
                      {kind === "deadline" ? "⏰ " : <span className={priorityTone(e.overallScore)}>● </span>}
                      {e.name}
                    </Link>
                  ))}
                  {items.length > 4 && <p className="text-[10px] text-ink-400">+{items.length - 4} more</p>}
                </div>
              );
            })}
          </div>
        </div>
      )}
      <p className="mt-3 text-xs text-ink-400">● colour = overall score · ⏰ = registration deadline</p>
    </ExpoShell>
  );
}
