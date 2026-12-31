"use client";

import Link from "next/link";
import { useState } from "react";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { Banner, Button, PageHeader, Section } from "@/components/ui";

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
  { value: "ALL", fileName: "all clients", label: "All clients", hint: "Every status ever recorded." },
] as const;

type StatusValue = (typeof STATUS_FILTERS)[number]["value"];
type Duplicates = "keep" | "remove";

// e.g. "campaign all baskets active no duplicates.xlsx": basket(s) and status(es) named as in the
// subscriber export's file names, then the option picked.
function exportFileName(selected: Set<string>, statuses: Set<StatusValue>, duplicates: Duplicates | null, oneBasket: boolean): string {
  const baskets =
    selected.size === PORTFOLIOS.length ? "all baskets" : PORTFOLIOS.filter((p) => selected.has(p.code)).map((p) => p.fileName).join("-");
  const status = STATUS_FILTERS.filter((f) => statuses.has(f.value)).map((f) => f.fileName).join("-");
  const option = oneBasket ? "one basket only" : duplicates === "remove" ? "no duplicates" : "every basket";
  return `campaign ${baskets} ${status} ${option}.xlsx`;
}

export default function CampaignExportPage() {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(PORTFOLIOS.map((p) => p.code)));
  const [statuses, setStatuses] = useState<Set<StatusValue>>(new Set<StatusValue>(["ACTIVE"]));
  // Asked every time, with no answer picked in advance.
  const [duplicates, setDuplicates] = useState<Duplicates | null>(null);
  const [oneBasket, setOneBasket] = useState(false);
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
    if (selected.size === 0) {
      setError("Pick at least one basket.");
      return;
    }
    if (statuses.size === 0) {
      setError("Pick at least one status.");
      return;
    }
    if (!oneBasket && duplicates === null) {
      setError("Choose whether to remove duplicates.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const blob = await api.postBlob("/api/campaign-export", {
        portfolioCodes: [...selected],
        statusFilters: STATUS_FILTERS.filter((f) => statuses.has(f.value)).map((f) => f.value),
        removeDuplicates: !oneBasket && duplicates === "remove",
        onlyOneBasket: oneBasket,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = exportFileName(selected, statuses, duplicates, oneBasket);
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

  const option = (checked: boolean, onChange: () => void, label: string, hint: string, type: "radio" | "checkbox", disabled = false) => (
    <label className={`flex items-start gap-2.5 rounded-md px-2 py-1.5 ${disabled ? "opacity-50" : "hover:bg-ink-50"}`}>
      <input type={type} checked={checked} onChange={onChange} disabled={disabled} className="mt-0.5 h-3.5 w-3.5" />
      <span>
        <span className="block text-[13px] font-medium text-ink-800">{label}</span>
        <span className="block text-xs text-ink-400">{hint}</span>
      </span>
    </label>
  );

  return (
    <div>
      <NavBar />
      <main className="page-shell max-w-2xl">
        <PageHeader
          title="Campaign Export"
          description="Download an Excel file of clients by basket, with each person's basket in its own column, ready for a campaign."
        />

        <p className="-mt-5 mb-8 text-[13px] text-ink-500">
          The same baskets, statuses and rules as{" "}
          <Link href="/subscriber-export" className="font-medium text-ink-800 underline underline-offset-2">
            Export Subscribers
          </Link>
          . The{" "}
          <Link href="/suppression-list" className="font-medium text-ink-800 underline underline-offset-2">
            Suppression List
          </Link>{" "}
          is applied as in every download.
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
              <div key={f.value}>{option(statuses.has(f.value), () => toggleStatus(f.value), f.label, f.hint, "checkbox")}</div>
            ))}
          </div>
        </Section>

        <Section title="Who to include">
          <div className="flex flex-col gap-2">
            {option(
              oneBasket,
              () => setOneBasket((v) => !v),
              "Only people with one basket",
              "Only those who hold exactly one basket in the statuses ticked above, counting every basket, not just the ones ticked. With Active ticked, someone active in one basket and unsubscribed from another counts as one basket.",
              "checkbox",
            )}
          </div>
        </Section>

        <Section title="Remove duplicates?">
          <div className="flex flex-col gap-2">
            {option(
              duplicates === "keep",
              () => setDuplicates("keep"),
              "No, keep every basket",
              "Someone in three of the ticked baskets appears three times, once under each basket.",
              "radio",
              oneBasket,
            )}
            {option(
              duplicates === "remove",
              () => setDuplicates("remove"),
              "Yes, one basket per person",
              "Each person (same PAN, or same email when there is no PAN) appears once, under one basket only: an active basket first, then unsubscribed, then requested access; among equals, the first in the list above.",
              "radio",
              oneBasket,
            )}
          </div>
          {oneBasket && <p className="mt-2 text-xs text-ink-400">Not needed: with one basket per person there are no duplicates.</p>}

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
