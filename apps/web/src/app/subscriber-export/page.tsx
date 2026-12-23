"use client";

import Link from "next/link";
import { useState } from "react";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { Banner, Button, PageHeader, Section } from "@/components/ui";

// fileName: the short basket name used in the downloaded file's name (see exportFileName).
const PORTFOLIOS = [
  { code: "GREEN_ENERGY", name: "Green Energy", fileName: "green" },
  { code: "TECHSTACK_THEME", name: "TechStack", fileName: "techstack" },
  { code: "TRENDS_TRILOGY", name: "Trilogy", fileName: "trilogy" },
  { code: "IPO_PORTFOLIO", name: "IPO Basket", fileName: "ipo" },
  { code: "CONSUMER_PORTFOLIO", name: "Consumer Trends", fileName: "consumer" },
  { code: "MAKE_IN_INDIA", name: "Make in India", fileName: "make in india" },
  { code: "MID_SMALL_CAP", name: "Mid & Small Cap", fileName: "mid small cap" },
];

const STATUS_FILTERS = [
  { value: "ACTIVE", fileName: "active", label: "Active subscribers", hint: "Subscribed, grace period, or cancelled-but-still-active this cycle." },
  { value: "UNSUB", fileName: "unsubscribed", label: "Unsubscribed", hint: "Only those who have unsubscribed (a renewed old cycle counts as unsubscribed)." },
  { value: "REQUESTED", fileName: "requested access", label: "Requested access", hint: "Only those who requested access but haven't subscribed." },
  { value: "ALL", fileName: "all clients", label: "All clients", hint: "Every status ever recorded, from the start till date — the complete history. Leave all baskets unticked to get every client on file, including closed baskets." },
] as const;

type StatusValue = (typeof STATUS_FILTERS)[number]["value"];

// e.g. "green active 02112026.xlsx" — basket(s), status(es), then today's date (DDMMYYYY, India
// time), as asked for by the user. Several baskets are joined with "-" in the page's order, and so
// are several statuses ("green active-unsubscribed 02112026.xlsx"); every basket selected becomes
// "all baskets"; no basket (only allowed with All clients — every client on file) leaves the basket
// part out: "all clients 05112026.xlsx".
function exportFileName(selected: Set<string>, statuses: Set<StatusValue>): string {
  const baskets =
    selected.size === 0
      ? ""
      : selected.size === PORTFOLIOS.length
        ? "all baskets"
        : PORTFOLIOS.filter((p) => selected.has(p.code)).map((p) => p.fileName).join("-");
  const status = STATUS_FILTERS.filter((f) => statuses.has(f.value)).map((f) => f.fileName).join("-");
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "2-digit", year: "numeric" })
    .formatToParts(new Date());
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${baskets ? `${baskets} ` : ""}${status} ${part("day")}${part("month")}${part("year")}.xlsx`;
}

export default function SubscriberExportPage() {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [statuses, setStatuses] = useState<Set<StatusValue>>(new Set<StatusValue>(["ACTIVE"]));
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

  // Any mix of Active / Unsubscribed / Requested access; All clients already holds every status, so
  // ticking it clears the others and ticking another clears it.
  function toggleStatus(value: StatusValue) {
    setStatuses((prev) => {
      const next = new Set(prev);
      if (next.has(value)) next.delete(value);
      else if (value === "ALL") return new Set<StatusValue>(["ALL"]);
      else {
        next.delete("ALL");
        next.add(value);
      }
      return next;
    });
  }

  function toggleAll() {
    setSelected((prev) => (prev.size === PORTFOLIOS.length ? new Set() : new Set(PORTFOLIOS.map((p) => p.code))));
  }

  async function handleExport() {
    if (statuses.size === 0) {
      setError("Pick at least one status.");
      return;
    }
    if (selected.size === 0 && !statuses.has("ALL")) {
      setError("Pick at least one basket first — or choose All clients to export everyone.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const blob = await api.postBlob("/api/subscriber-export", {
        portfolioCodes: [...selected],
        statusFilters: STATUS_FILTERS.filter((f) => statuses.has(f.value)).map((f) => f.value),
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = exportFileName(selected, statuses);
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

        <p className="-mt-5 mb-8 text-[13px] text-ink-500">
          Clients on the{" "}
          <Link href="/suppression-list" className="font-medium text-ink-800 underline underline-offset-2">
            Suppression List
          </Link>{" "}
          are applied to every download: left out entirely, or without their email or mobile, as they asked.
        </p>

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
                  type="checkbox"
                  checked={statuses.has(f.value)}
                  onChange={() => toggleStatus(f.value)}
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
