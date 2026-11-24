"use client";

import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { Banner, Button, Field, PageHeader, Section } from "@/components/ui";

interface BudgetStatus {
  month: string;
  capInr: number;
  spentInr: number;
  mode: "CLAUDE" | "PAUSED" | "GEMINI";
  defaultCapInr: number;
  model: string;
  claudeConfigured: boolean;
}

const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;

function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
}

export default function AiBudgetPage() {
  const [status, setStatus] = useState<BudgetStatus | null>(null);
  const [askingNewCap, setAskingNewCap] = useState(false);
  const [newCap, setNewCap] = useState("");
  const [busy, setBusy] = useState<"continue" | "gemini" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<BudgetStatus>("/api/ai-budget")
      .then(setStatus)
      .catch((err) => setError(err instanceof ApiError ? err.message : "Couldn't load the AI budget"));
  }, []);

  async function decide(action: "CONTINUE" | "GEMINI") {
    setBusy(action === "CONTINUE" ? "continue" : "gemini");
    setError(null);
    try {
      const updated = await api.post<BudgetStatus>("/api/ai-budget/decision", action === "CONTINUE" ? { action, newCapInr: Number(newCap) } : { action });
      setStatus(updated);
      setAskingNewCap(false);
      setNewCap("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't work — try again");
    } finally {
      setBusy(null);
    }
  }

  const pct = status ? Math.min(100, Math.round((status.spentInr / status.capInr) * 100)) : 0;

  return (
    <div>
      <NavBar />
      <main className="page-shell max-w-2xl">
        <PageHeader
          title="AI budget"
          description="Claude reads the rebalance PDFs and checks content before approval. Its spend is capped each month; Gemini (free) takes over when it isn't used."
        />

        {error && <Banner>{error}</Banner>}

        {status && (
          <>
            {!status.claudeConfigured && <Banner>No Anthropic API key is set, so everything runs on Gemini.</Banner>}

            <Section title={monthLabel(status.month)}>
              <div className="flex flex-col gap-3">
                <div className="flex items-baseline justify-between">
                  <p className="text-2xl font-semibold text-ink-950">{inr(status.spentInr)}</p>
                  <p className="text-sm text-ink-500">of {inr(status.capInr)} limit</p>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-ink-100">
                  <div className={`h-full ${pct >= 100 ? "bg-red-600" : pct >= 80 ? "bg-amber-500" : "bg-accent-500"}`} style={{ width: `${pct}%` }} />
                </div>
                <p className="text-sm text-ink-600">
                  {status.mode === "CLAUDE" && <>Using <strong>Claude</strong> ({status.model}). You'll get an email at 80% and when the limit is reached.</>}
                  {status.mode === "PAUSED" && <><strong>Limit reached — Claude is paused</strong> and Gemini is handling everything until you choose below.</>}
                  {status.mode === "GEMINI" && <>Using <strong>Gemini</strong> until the end of the month, as you chose.</>}
                </p>
                <p className="text-xs text-ink-400">
                  Resets on the 1st: every new month starts at {inr(status.defaultCapInr)} on Claude.
                </p>
              </div>
            </Section>

            {status.mode !== "CLAUDE" && (
              <Section title={status.mode === "PAUSED" ? "What should happen for the rest of this month?" : "Change of plan?"}>
                {!askingNewCap ? (
                  <div className="flex flex-wrap gap-3">
                    <Button variant="primary" size="md" onClick={() => setAskingNewCap(true)}>
                      Keep using Claude
                    </Button>
                    {status.mode === "PAUSED" && (
                      <Button size="md" busy={busy === "gemini"} onClick={() => decide("GEMINI")}>
                        Switch to Gemini until month end
                      </Button>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col gap-3">
                    <Field
                      label="New limit until the end of this month (₹)"
                      hint={`Has to be more than what's been spent so far (${inr(status.spentInr)}). If it's reached too, you'll be asked again.`}
                    >
                      <input
                        type="number"
                        min={Math.ceil(status.spentInr) + 1}
                        value={newCap}
                        onChange={(e) => setNewCap(e.target.value)}
                        placeholder={String(Math.ceil(status.capInr + 600))}
                        className="field-input"
                        autoFocus
                      />
                    </Field>
                    <div className="flex gap-3">
                      <Button variant="primary" busy={busy === "continue"} disabled={!newCap || Number(newCap) <= status.spentInr} onClick={() => decide("CONTINUE")}>
                        Save and continue with Claude
                      </Button>
                      <Button variant="ghost" onClick={() => setAskingNewCap(false)}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                )}
              </Section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
