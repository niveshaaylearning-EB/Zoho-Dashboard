"use client";

import { useState } from "react";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { Banner, Button, PageHeader, Section } from "@/components/ui";

const PORTFOLIOS = [
  { code: "GREEN_ENERGY", name: "Green Energy" },
  { code: "TECHSTACK_THEME", name: "TechStack" },
  { code: "TRENDS_TRILOGY", name: "Trilogy" },
  { code: "IPO_PORTFOLIO", name: "IPO Basket" },
  { code: "CONSUMER_PORTFOLIO", name: "Consumer Trends" },
  { code: "MAKE_IN_INDIA", name: "Make in India" },
  { code: "MID_SMALL_CAP", name: "Mid & Small Cap" },
];

const STATUS_FILTERS = [
  { value: "ACTIVE", label: "Active subscribers", hint: "Subscribed, grace period, or cancelled-but-still-active this cycle." },
  { value: "UNSUB", label: "Unsubscribed", hint: "Only those who have unsubscribed." },
  { value: "ALL", label: "All clients", hint: "Every status ever recorded, from the start till date — the complete history." },
] as const;

export default function SubscriberExportPage() {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [statusFilter, setStatusFilter] = useState<(typeof STATUS_FILTERS)[number]["value"]>("ACTIVE");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function toggle(code: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  }

  function toggleAll() {
    setSelected((prev) => (prev.size === PORTFOLIOS.length ? new Set() : new Set(PORTFOLIOS.map((p) => p.code))));
  }

  async function handleExport() {
    if (selected.size === 0) {
      setError("Pick at least one basket first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const blob = await api.postBlob("/api/subscriber-export", {
        portfolioCodes: [...selected],
        statusFilter,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "subscribers-export.xlsx";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to build that export");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <NavBar />
      <main className="page-shell max-w-2xl">
        <PageHeader title="Export Subscribers" description="Download an Excel file of subscribers for one or more baskets." />

        {error && <Banner>{error}</Banner>}

        <Section title="Baskets" action={<button onClick={toggleAll} className="text-xs font-medium text-ink-500 hover:text-ink-900">{selected.size === PORTFOLIOS.length ? "Deselect all" : "Select all"}</button>}>
          <div className="grid grid-cols-2 gap-2">
            {PORTFOLIOS.map((p) => (
              <label key={p.code} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[13px] text-ink-700 hover:bg-ink-50">
                <input type="checkbox" checked={selected.has(p.code)} onChange={() => toggle(p.code)} className="h-3.5 w-3.5" />
                {p.name}
              </label>
            ))}
          </div>
        </Section>

        <Section title="Status">
          <div className="flex flex-col gap-2">
            {STATUS_FILTERS.map((f) => (
              <label key={f.value} className="flex items-start gap-2.5 rounded-md px-2 py-1.5 hover:bg-ink-50">
                <input
                  type="radio"
                  name="statusFilter"
                  checked={statusFilter === f.value}
                  onChange={() => setStatusFilter(f.value)}
                  className="mt-0.5 h-3.5 w-3.5"
                />
                <span>
                  <span className="block text-[13px] font-medium text-ink-800">{f.label}</span>
                  <span className="block text-xs text-ink-400">{f.hint}</span>
                </span>
              </label>
            ))}
          </div>

          <div className="mt-5">
            <Button variant="primary" busy={busy} onClick={handleExport}>
              Download Excel
            </Button>
          </div>
        </Section>
      </main>
    </div>
  );
}
