"use client";

import Link from "next/link";
import { useState } from "react";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { Banner, Button, Field, PageHeader, Section } from "@/components/ui";

// Same baskets and statuses as Export Subscribers (subscriber-export/page.tsx).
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
  { value: "ALL", fileName: "all clients", label: "All clients", hint: "Every status ever recorded. Leave all baskets unticked to include every client on file, including closed baskets." },
] as const;

type StatusValue = (typeof STATUS_FILTERS)[number]["value"];

/** Today in India time as YYYY-MM-DD. */
function todayIst(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
}

/** The first and last day of the month `offset` months from today (India time), as YYYY-MM-DD. */
function monthRange(offset: number): { from: string; to: string } {
  const [y, m] = todayIst().split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + offset, 1));
  const last = new Date(Date.UTC(y, m + offset, 0));
  return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
}

const ddmmyyyy = (iso: string) => iso.split("-").reverse().join("");

// e.g. "birthdays 01012026-31012026 all baskets active.xlsx": the range, then basket(s) and
// status(es) named as in the subscriber export's file names.
function exportFileName(from: string, to: string, selected: Set<string>, statuses: Set<StatusValue>): string {
  const baskets =
    selected.size === 0
      ? ""
      : selected.size === PORTFOLIOS.length
        ? "all baskets"
        : PORTFOLIOS.filter((p) => selected.has(p.code)).map((p) => p.fileName).join("-");
  const status = STATUS_FILTERS.filter((f) => statuses.has(f.value)).map((f) => f.fileName).join("-");
  return `birthdays ${ddmmyyyy(from)}-${ddmmyyyy(to)} ${baskets ? `${baskets} ` : ""}${status}.xlsx`;
}

export default function BirthdayExportPage() {
  const [range, setRange] = useState(() => monthRange(0));
  const [selected, setSelected] = useState<Set<string>>(() => new Set(PORTFOLIOS.map((p) => p.code)));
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

  function toggleAll() {
    setSelected((prev) => (prev.size === PORTFOLIOS.length ? new Set() : new Set(PORTFOLIOS.map((p) => p.code))));
  }

  // As on Export Subscribers: All clients already holds every status, so it clears the others.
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

  async function handleExport() {
    if (!range.from || !range.to) {
      setError("Pick both dates.");
      return;
    }
    if (range.to < range.from) {
      setError("The end date is before the start date.");
      return;
    }
    if (statuses.size === 0) {
      setError("Pick at least one status.");
      return;
    }
    if (selected.size === 0 && !statuses.has("ALL")) {
      setError("Pick at least one basket first — or choose All clients to include everyone.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const blob = await api.postBlob("/api/birthday-export", {
        from: range.from,
        to: range.to,
        portfolioCodes: [...selected],
        statusFilters: STATUS_FILTERS.filter((f) => statuses.has(f.value)).map((f) => f.value),
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = exportFileName(range.from, range.to, selected, statuses);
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

  const quick = (label: string, offset: number) => (
    <button type="button" onClick={() => setRange(monthRange(offset))} className="text-xs font-medium text-ink-500 hover:text-ink-900">
      {label}
    </button>
  );

  return (
    <div>
      <NavBar />
      <main className="page-shell max-w-2xl">
        <PageHeader
          title="Birthday Export"
          description="Download an Excel file of clients whose birthday falls between two dates, with each of their baskets in its own column."
        />

        <p className="-mt-5 mb-8 text-[13px] text-ink-500">
          Dates of birth come from the subscription file uploaded in{" "}
          <Link href="/update-clients" className="font-medium text-ink-800 underline underline-offset-2">
            Update Clients
          </Link>
          . The{" "}
          <Link href="/suppression-list" className="font-medium text-ink-800 underline underline-offset-2">
            Suppression List
          </Link>{" "}
          is applied as in every download.
        </p>

        {error && <Banner>{error}</Banner>}

        <Section
          title="Birthdays between"
          action={
            <div className="flex gap-3">
              {quick("This month", 0)}
              {quick("Next month", 1)}
            </div>
          }
        >
          <div className="grid grid-cols-2 gap-4">
            <Field label="From">
              <input type="date" className="field-input" value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
            </Field>
            <Field label="To">
              <input type="date" className="field-input" value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
            </Field>
          </div>
          <p className="mt-2 text-xs text-ink-400">Only the day and month count, whatever the year of birth. Up to one year at a time.</p>
        </Section>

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
                <input type="checkbox" checked={statuses.has(f.value)} onChange={() => toggleStatus(f.value)} className="mt-0.5 h-3.5 w-3.5" />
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
