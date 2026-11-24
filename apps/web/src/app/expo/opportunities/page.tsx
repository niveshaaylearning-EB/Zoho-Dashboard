"use client";

import Link from "next/link";
import { Banner, EmptyState, Section } from "@/components/ui";
import { EventTable, ExpoShell, ScoreCell, fmtRange, useLoad } from "@/components/expo";
import type { ExpoEvent } from "@/lib/expoTypes";

type List = { events: ExpoEvent[]; total: number };

function Ranked({ product, title, href }: { product: "equity" | "aif" | "distribution"; title: string; href: string }) {
  const { data, error } = useLoad<List>(`/api/expo/events?sort=${product}&product=${product}&minScore=1&pageSize=8`);
  return (
    <Section title={title} action={<Link href={href} className="text-xs text-ink-500 hover:text-ink-900">All →</Link>}>
      {error && <Banner>{error}</Banner>}
      {!data ? (
        <EmptyState>Loading…</EmptyState>
      ) : data.events.length ? (
        <ul className="divide-y divide-ink-100 text-[13px]">
          {data.events.map((e) => (
            <li key={e.id} className="flex items-start gap-3 py-2.5">
              <span className="w-8 shrink-0 text-right text-base">
                <ScoreCell score={e.scores?.[product]?.score} />
              </span>
              <div className="min-w-0 flex-1">
                <Link href={`/expo/events/${e.id}`} className="font-medium text-ink-950 hover:underline">
                  {e.name}
                </Link>
                <p className="text-xs text-ink-500">
                  {fmtRange(e.startDate, e.endDate, e.dateTextOriginal)} · {e.city ?? "City unknown"}
                  {e.recommendation && ` · ${e.recommendation.participation.join(", ")}`}
                </p>
                {e.scores?.[product]?.rationale && <p className="mt-0.5 line-clamp-2 text-xs text-ink-400">{e.scores[product].rationale}</p>}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState>No scored events yet.</EmptyState>
      )}
    </Section>
  );
}

export default function OpportunitiesPage() {
  const { data } = useLoad<List>("/api/expo/events?sort=overall&minScore=1&pageSize=20");
  return (
    <ExpoShell title="Opportunity Center" description="The best upcoming events for each product, with how to take part and why.">
      <div className="space-y-8">
        <div className="grid gap-8 xl:grid-cols-3 [&>section]:border-t-0 [&>section]:pt-0">
          <Ranked product="equity" title="Equity basket" href="/expo/events?product=equity&sort=equity" />
          <Ranked product="aif" title="AIF" href="/expo/aif" />
          <Ranked product="distribution" title="Distribution" href="/expo/distributor" />
        </div>
        <Section title="All scored opportunities, by overall score">
          {!data ? <EmptyState>Loading…</EmptyState> : data.events.length ? <EventTable events={data.events} /> : <EmptyState>No scored events yet.</EmptyState>}
        </Section>
      </div>
    </ExpoShell>
  );
}
