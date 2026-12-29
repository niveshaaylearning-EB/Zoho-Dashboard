"use client";

import { useState } from "react";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { Banner, Button, PageHeader, Section } from "@/components/ui";

interface ParsedContact {
  email: string;
  firstName: string;
  phone: string;
  pan: string;
  dob: string;
  cycleStatus: string;
}

interface Basket {
  portfolioCode: string;
  portfolioName: string;
  oldCount: number;
  newCount: number;
}

interface ApplyResult {
  clientsCreated: number;
  clientsUpdated: number;
  portfolioLinksCreated: number;
  portfolioLinksRemoved: number;
}

export default function UpdateClientsPage() {
  const [busy, setBusy] = useState<"parsing" | "applying" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [baskets, setBaskets] = useState<Basket[] | null>(null);
  const [contactsByPortfolio, setContactsByPortfolio] = useState<Record<string, ParsedContact[]> | null>(null);
  const [applyResults, setApplyResults] = useState<Record<string, ApplyResult> | null>(null);

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy("parsing");
    setError(null);
    setBaskets(null);
    setContactsByPortfolio(null);
    setApplyResults(null);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const data = await api.postFormData<{ baskets: Basket[]; contactsByPortfolio: Record<string, ParsedContact[]> }>(
        "/api/audience-file/parse",
        formData,
      );
      setBaskets(data.baskets);
      setContactsByPortfolio(data.contactsByPortfolio);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to read that file");
    } finally {
      setBusy(null);
    }
  }

  async function confirmUpdate() {
    if (!contactsByPortfolio) return;
    setBusy("applying");
    setError(null);
    try {
      const data = await api.post<{ results: Record<string, ApplyResult> }>("/api/audience-file/apply", { contactsByPortfolio });
      setApplyResults(data.results);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to update the client list");
    } finally {
      setBusy(null);
    }
  }

  const totalOld = baskets?.reduce((sum, b) => sum + b.oldCount, 0) ?? 0;
  const totalNew = baskets?.reduce((sum, b) => sum + b.newCount, 0) ?? 0;

  return (
    <div>
      <NavBar />
      <main className="page-shell max-w-2xl">
        <PageHeader
          title="Update Clients"
          description="Upload your client list once — every basket's active subscribers update together."
        />

        {error && <Banner>{error}</Banner>}

        <Section>
          <div className="flex flex-col items-center gap-4 py-10 text-center">
            <label className="btn btn-primary btn-md cursor-pointer">
              {busy === "parsing" ? "Reading your file…" : "Upload client list (.xlsx)"}
              <input type="file" accept=".xlsx" className="hidden" onChange={handleUpload} disabled={busy !== null} />
            </label>
            {busy === "parsing" && <p className="text-xs text-ink-400">This can take about a minute for the full client list.</p>}
            {!baskets && busy !== "parsing" && (
              <p className="max-w-sm text-xs text-ink-400">
                Pick your subscription export file. We'll show you exactly what will change before touching anything.
              </p>
            )}
          </div>
        </Section>

        {baskets && !applyResults && (
          <Section title="Review before confirming">
            <div className="divide-y divide-ink-150 border-t border-ink-150">
              {baskets.map((b) => {
                const change = b.newCount - b.oldCount;
                return (
                  <div key={b.portfolioCode} className="flex items-center justify-between py-2.5 text-[13px]">
                    <span className="text-ink-700">{b.portfolioName}</span>
                    <div className="flex items-center gap-4 text-xs text-ink-400">
                      <span>{b.oldCount} → {b.newCount}</span>
                      <span className={change > 0 ? "text-emerald-600" : change < 0 ? "text-red-600" : "text-ink-400"}>
                        {change > 0 ? `+${change}` : change}
                      </span>
                    </div>
                  </div>
                );
              })}
              <div className="flex items-center justify-between py-2.5 text-[13px] font-medium">
                <span className="text-ink-950">Total</span>
                <span className="text-ink-950">
                  {totalOld} → {totalNew}
                </span>
              </div>
            </div>

            <div className="mt-5">
              <Button busy={busy === "applying"} onClick={confirmUpdate}>
                Confirm and update all baskets
              </Button>
            </div>
          </Section>
        )}

        {applyResults && (
          <Section title="Done">
            <div className="divide-y divide-ink-150 border-t border-ink-150">
              {baskets?.map((b) => {
                const r = applyResults[b.portfolioCode];
                if (!r) return null;
                return (
                  <div key={b.portfolioCode} className="py-2.5 text-[13px]">
                    <p className="text-ink-700">{b.portfolioName}</p>
                    <p className="text-xs text-ink-400">
                      {r.clientsCreated} new client(s), {r.clientsUpdated} updated, {r.portfolioLinksCreated} linked, {r.portfolioLinksRemoved}{" "}
                      removed
                    </p>
                  </div>
                );
              })}
            </div>
            <p className="mt-4 text-sm text-emerald-600">All baskets updated successfully.</p>
            <p className="mt-1 text-xs text-ink-400">
              Also syncing these contacts into each basket's Zoho list in the background — this can take a while for large lists, no need to
              wait here.
            </p>
          </Section>
        )}
      </main>
    </div>
  );
}
