"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Banner, Button, EmptyState } from "@/components/ui";
import { CATEGORY_LABELS, EventTable, ExpoShell, PIPELINE_LABELS, useLoad } from "@/components/expo";
import type { ExpoEvent } from "@/lib/expoTypes";

interface ListResponse {
  events: ExpoEvent[];
  total: number;
  facets: { cities: string[]; states: string[] };
}

const FILTER_KEYS = ["q", "city", "state", "category", "audience", "product", "minScore", "verification", "status", "participation", "maxCost", "from", "to", "includePast", "sort"] as const;
type Filters = Partial<Record<(typeof FILTER_KEYS)[number], string>>;

const PARTICIPATION = ["visitor", "speaker", "panelist", "exhibitor", "sponsor", "networking", "skip"];

/** The full Event Explorer — also reused (with a fixed product) by the Distributor and AIF pages. */
export function EventExplorer({ product, title, description }: { product?: "equity" | "aif" | "distribution"; title: string; description: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const initial: Filters = {};
  for (const k of FILTER_KEYS) {
    const v = params.get(k);
    if (v) initial[k] = v;
  }
  if (product) {
    initial.product = product;
    initial.sort ??= product;
  }
  const [filters, setFilters] = useState<Filters>(initial);
  const [applied, setApplied] = useState<Filters>(initial);
  const [page, setPage] = useState(1);

  const qs = new URLSearchParams({ ...(applied as Record<string, string>), page: String(page), pageSize: "50" }).toString();
  const { data, error } = useLoad<ListResponse>(`/api/expo/events?${qs}`);

  useEffect(() => {
    if (product) return;
    const shown = new URLSearchParams(applied as Record<string, string>).toString();
    router.replace(`/expo/events${shown ? `?${shown}` : ""}`, { scroll: false });
  }, [applied, product, router]);

  const set = (k: keyof Filters, v: string) => setFilters((f) => ({ ...f, [k]: v || undefined }));
  const apply = () => {
    const clean = Object.fromEntries(Object.entries(filters).filter(([, v]) => v)) as Filters;
    setApplied(clean);
    setPage(1);
  };
  const reset = () => {
    const base: Filters = product ? { product, sort: product } : {};
    setFilters(base);
    setApplied(base);
    setPage(1);
  };

  return (
    <ExpoShell title={title} description={description}>
      {error && <Banner>{error}</Banner>}
      <form
        className="card mb-6 grid grid-cols-2 gap-3 px-4 py-4 md:grid-cols-4 xl:grid-cols-6"
        onSubmit={(e) => {
          e.preventDefault();
          apply();
        }}
      >
        <input className="field-input col-span-2" placeholder="Search name, organizer, venue…" value={filters.q ?? ""} onChange={(e) => set("q", e.target.value)} />
        <select className="field-input" value={filters.city ?? ""} onChange={(e) => set("city", e.target.value)}>
          <option value="">Any city</option>
          {data?.facets.cities.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <select className="field-input" value={filters.state ?? ""} onChange={(e) => set("state", e.target.value)}>
          <option value="">Any state</option>
          {data?.facets.states.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select className="field-input" value={filters.category ?? ""} onChange={(e) => set("category", e.target.value)}>
          <option value="">Any category</option>
          {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <input className="field-input" placeholder="Audience (e.g. HNI, MFD)" value={filters.audience ?? ""} onChange={(e) => set("audience", e.target.value)} />
        {!product && (
          <select className="field-input" value={filters.product ?? ""} onChange={(e) => set("product", e.target.value)}>
            <option value="">Score: overall</option>
            <option value="equity">Score: equity basket</option>
            <option value="aif">Score: AIF</option>
            <option value="distribution">Score: distribution</option>
          </select>
        )}
        <input className="field-input" type="number" min={0} max={100} placeholder="Min score" value={filters.minScore ?? ""} onChange={(e) => set("minScore", e.target.value)} />
        <select className="field-input" value={filters.verification ?? ""} onChange={(e) => set("verification", e.target.value)}>
          <option value="">Any verification</option>
          <option value="VERIFIED,DATE_CONFIRMED">Verified</option>
          <option value="PARTIALLY_VERIFIED">Partially verified</option>
          <option value="UNVERIFIED">Unverified</option>
        </select>
        <select className="field-input" value={filters.status ?? ""} onChange={(e) => set("status", e.target.value)}>
          <option value="">Any status</option>
          {Object.entries(PIPELINE_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <select className="field-input" value={filters.participation ?? ""} onChange={(e) => set("participation", e.target.value)}>
          <option value="">Any participation</option>
          {PARTICIPATION.map((p) => (
            <option key={p} value={p}>
              {p.charAt(0).toUpperCase() + p.slice(1)}
            </option>
          ))}
        </select>
        <input className="field-input" type="number" min={0} placeholder="Max ticket ₹" value={filters.maxCost ?? ""} onChange={(e) => set("maxCost", e.target.value)} />
        <input className="field-input" type="date" title="From" value={filters.from ?? ""} onChange={(e) => set("from", e.target.value)} />
        <input className="field-input" type="date" title="To" value={filters.to ?? ""} onChange={(e) => set("to", e.target.value)} />
        <select className="field-input" value={filters.sort ?? (product ?? "date")} onChange={(e) => set("sort", e.target.value)}>
          <option value="date">Sort: date</option>
          <option value="overall">Sort: overall score</option>
          <option value="equity">Sort: equity score</option>
          <option value="aif">Sort: AIF score</option>
          <option value="distribution">Sort: distribution score</option>
          <option value="discovered">Sort: newest found</option>
          <option value="name">Sort: name</option>
        </select>
        <label className="flex items-center gap-2 text-xs text-ink-600">
          <input type="checkbox" checked={filters.includePast === "true"} onChange={(e) => set("includePast", e.target.checked ? "true" : "")} />
          Include past events
        </label>
        <div className="col-span-2 flex items-center gap-2 md:col-span-4 xl:col-span-6">
          <Button variant="primary" type="submit">
            Apply filters
          </Button>
          <Button variant="ghost" type="button" onClick={reset}>
            Reset
          </Button>
          {data && <span className="ml-auto text-xs text-ink-400">{data.total} events</span>}
        </div>
      </form>

      {!data ? (
        <EmptyState>Loading…</EmptyState>
      ) : data.events.length ? (
        <>
          <EventTable events={data.events} emphasis={product} />
          {data.total > 50 && (
            <div className="mt-4 flex items-center justify-end gap-2 text-xs text-ink-500">
              <Button variant="ghost" disabled={page === 1} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              Page {page} of {Math.ceil(data.total / 50)}
              <Button variant="ghost" disabled={page * 50 >= data.total} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </div>
          )}
        </>
      ) : (
        <EmptyState>No events match these filters.</EmptyState>
      )}
    </ExpoShell>
  );
}

