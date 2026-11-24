"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/apiClient";
import { Banner, Button, EmptyState, Field, Section } from "@/components/ui";
import { ExpoShell, CATEGORY_LABELS, fmtWhen, useLoad } from "@/components/expo";

type Tier = "core" | "rotation" | "long";
interface Config {
  weights: { equity: Record<string, number>; aif: Record<string, number>; distribution: Record<string, number> };
  bands: { excellent: number; high: number; moderate: number; low: number };
  lowConfidencePenalty: number;
  cities: { tier1: string[]; gujarat: string[]; additional: string[] };
  queries: { text: string; category: string; tier: Tier }[];
  budgets: { maxSearchesPerDay: number; maxSearchesPerRun: number; maxPagesPerRun: number; maxScoringsPerRun: number };
  schedule: { enabled: boolean; dailyHourIst: number; weeklyDayIst: number };
  alerts: { highScore: number; strongProduct: number; deadlineDays: number; soonDays: number; email: boolean };
  costAssumptions: { originCity: string; travelPerPersonInr: number; hotelPerNightInr: number; staffPerDayInr: number; people: number };
  models: { extraction: string; scoring: string; search: string };
}
interface SettingsResponse {
  config: Config;
  defaults: Config;
  suggestions: { createdAt: string; output: { queries?: { text: string; category: string; rationale: string }[]; proposedSources?: number } } | null;
  canEdit: boolean;
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const PRODUCTS = [
  ["equity", "Equity basket"],
  ["aif", "AIF"],
  ["distribution", "Distribution"],
] as const;
const human = (k: string) => k.replace(/_/g, " ").replace(/\b(ifa|mfd|hni|uhni)\b/gi, (m) => m.toUpperCase()).replace(/^./, (c) => c.toUpperCase());

function NumberInput({ value, onChange, disabled, min = 0, max }: { value: number; onChange: (n: number) => void; disabled: boolean; min?: number; max?: number }) {
  return <input className="field-input" type="number" min={min} max={max} value={Number.isFinite(value) ? value : ""} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} />;
}

export default function SettingsPage() {
  const { data, error, reload } = useLoad<SettingsResponse>("/api/expo/settings");
  const [cfg, setCfg] = useState<Config | null>(null);
  const [msg, setMsg] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [newQuery, setNewQuery] = useState<{ text: string; category: string; tier: Tier }>({ text: "", category: "fintech", tier: "rotation" });

  useEffect(() => {
    if (data) setCfg(structuredClone(data.config));
  }, [data]);

  if (error) return <ExpoShell title="Settings"><Banner>{error}</Banner></ExpoShell>;
  if (!data || !cfg) return <ExpoShell title="Settings"><EmptyState>Loading…</EmptyState></ExpoShell>;

  const ro = !data.canEdit;
  const up = (fn: (c: Config) => void) =>
    setCfg((c) => {
      const next = structuredClone(c!);
      fn(next);
      return next;
    });

  async function save(next: Config = cfg!) {
    setSaving(true);
    setMsg(null);
    try {
      await api.put("/api/expo/settings", next);
      setMsg({ tone: "success", text: "Settings saved." });
      reload();
    } catch (e) {
      setMsg({ tone: "error", text: (e as Error).message });
    } finally {
      setSaving(false);
    }
  }

  const dailyCostMax = Math.round(cfg.budgets.maxSearchesPerDay * 1.2 + cfg.budgets.maxPagesPerRun * 0.3 + cfg.budgets.maxScoringsPerRun * 3.5);

  return (
    <ExpoShell
      title="Settings"
      description={ro ? "How Expo searches, scores and alerts. Only the admin can change these." : "How Expo searches, scores and alerts. Changes apply from the next run."}
      actions={
        !ro && (
          <>
            <Button variant="ghost" onClick={() => setCfg(structuredClone(data.config))}>
              Undo changes
            </Button>
            <Button variant="primary" busy={saving} onClick={() => save()}>
              Save settings
            </Button>
          </>
        )
      }
    >
      {msg && <Banner tone={msg.tone}>{msg.text}</Banner>}
      <div className="space-y-8">
        <Section title="Automatic runs">
          <label className="flex items-center gap-2 text-sm text-ink-800">
            <input type="checkbox" disabled={ro} checked={cfg.schedule.enabled} onChange={(e) => up((c) => void (c.schedule.enabled = e.target.checked))} />
            Run discovery automatically
          </label>
          <p className="mt-1 text-xs text-ink-500">
            Off by default so nothing is spent until you choose. When on: daily searches, source checks, re-verification and deadline alerts at the hour below; weekly long-range search, rescoring and
            suggestions on the chosen day. Worst case about ₹{dailyCostMax}/day with the limits below — and the shared monthly AI cap always applies.
          </p>
          <div className="mt-3 grid max-w-md grid-cols-2 gap-3">
            <Field label="Daily at (IST hour)">
              <NumberInput value={cfg.schedule.dailyHourIst} min={0} max={23} disabled={ro} onChange={(n) => up((c) => void (c.schedule.dailyHourIst = n))} />
            </Field>
            <Field label="Weekly on">
              <select className="field-input" disabled={ro} value={cfg.schedule.weeklyDayIst} onChange={(e) => up((c) => void (c.schedule.weeklyDayIst = Number(e.target.value)))}>
                {DAYS.map((d, i) => (
                  <option key={d} value={i}>
                    {d}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </Section>

        <Section title="Spending limits">
          <div className="grid gap-3 md:grid-cols-4">
            {(
              [
                ["maxSearchesPerDay", "Web searches per day", "≈ ₹1 each"],
                ["maxSearchesPerRun", "Searches per run", ""],
                ["maxPagesPerRun", "Pages read per run", "≈ ₹0.2–1 each"],
                ["maxScoringsPerRun", "Events scored per run", "≈ ₹3 each"],
              ] as const
            ).map(([k, label, hint]) => (
              <Field key={k} label={label} hint={hint}>
                <NumberInput value={cfg.budgets[k]} disabled={ro} max={200} onChange={(n) => up((c) => void (c.budgets[k] = n))} />
              </Field>
            ))}
          </div>
        </Section>

        <Section title="Scoring weights">
          <p className="mb-3 text-xs text-ink-500">Each product&apos;s score is a weighted average of these factors (0–100 each). Weights don&apos;t have to add up to 100 — they&apos;re relative.</p>
          <div className="grid gap-6 lg:grid-cols-3">
            {PRODUCTS.map(([p, label]) => {
              const total = Object.values(cfg.weights[p]).reduce((a, b) => a + b, 0);
              return (
                <div key={p}>
                  <p className="mb-2 text-sm font-medium text-ink-900">
                    {label} <span className="text-xs font-normal text-ink-400">total {total}</span>
                  </p>
                  <div className="space-y-1.5">
                    {Object.entries(cfg.weights[p]).map(([k, v]) => (
                      <div key={k} className="flex items-center gap-2 text-[13px]">
                        <span className="flex-1 text-ink-600">{human(k)}</span>
                        <input className="field-input w-20" type="number" min={0} disabled={ro} value={v} onChange={(e) => up((c) => void (c.weights[p][k] = Number(e.target.value)))} />
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </Section>

        <Section title="Priority bands and alerts">
          <div className="grid gap-3 md:grid-cols-5">
            {(["excellent", "high", "moderate", "low"] as const).map((k) => (
              <Field key={k} label={`${human(k)} from`}>
                <NumberInput value={cfg.bands[k]} max={100} disabled={ro} onChange={(n) => up((c) => void (c.bands[k] = n))} />
              </Field>
            ))}
            <Field label="Low-confidence penalty" hint="Points off when evidence is thin">
              <NumberInput value={cfg.lowConfidencePenalty} max={50} disabled={ro} onChange={(n) => up((c) => void (c.lowConfidencePenalty = n))} />
            </Field>
            <Field label="Alert at overall score ≥">
              <NumberInput value={cfg.alerts.highScore} max={100} disabled={ro} onChange={(n) => up((c) => void (c.alerts.highScore = n))} />
            </Field>
            <Field label="“Strong for product” ≥">
              <NumberInput value={cfg.alerts.strongProduct} max={100} disabled={ro} onChange={(n) => up((c) => void (c.alerts.strongProduct = n))} />
            </Field>
            <Field label="Deadline alert (days before)">
              <NumberInput value={cfg.alerts.deadlineDays} min={1} disabled={ro} onChange={(n) => up((c) => void (c.alerts.deadlineDays = n))} />
            </Field>
            <Field label="“Coming soon” (days before)">
              <NumberInput value={cfg.alerts.soonDays} min={1} disabled={ro} onChange={(n) => up((c) => void (c.alerts.soonDays = n))} />
            </Field>
            <label className="flex items-end gap-2 pb-2 text-sm text-ink-700">
              <input type="checkbox" disabled={ro} checked={cfg.alerts.email} onChange={(e) => up((c) => void (c.alerts.email = e.target.checked))} />
              Also email alerts
            </label>
          </div>
        </Section>

        <Section title="Cost assumptions">
          <div className="grid gap-3 md:grid-cols-5">
            <Field label="Team travels from">
              <input className="field-input" disabled={ro} value={cfg.costAssumptions.originCity} onChange={(e) => up((c) => void (c.costAssumptions.originCity = e.target.value))} />
            </Field>
            {(
              [
                ["travelPerPersonInr", "Travel per person ₹"],
                ["hotelPerNightInr", "Hotel per night ₹"],
                ["staffPerDayInr", "Staff cost per day ₹"],
                ["people", "People per event"],
              ] as const
            ).map(([k, label]) => (
              <Field key={k} label={label}>
                <NumberInput value={cfg.costAssumptions[k]} disabled={ro} onChange={(n) => up((c) => void (c.costAssumptions[k] = n))} />
              </Field>
            ))}
          </div>
        </Section>

        <Section title="Cities">
          <div className="grid gap-3 md:grid-cols-3">
            {(
              [
                ["tier1", "Tier 1 (searched most)"],
                ["gujarat", "Gujarat"],
                ["additional", "Other cities (rotated)"],
              ] as const
            ).map(([k, label]) => (
              <Field key={k} label={label} hint="Comma-separated">
                <textarea
                  key={cfg.cities[k].join(",")}
                  className="field-input"
                  rows={3}
                  disabled={ro}
                  defaultValue={cfg.cities[k].join(", ")}
                  onBlur={(e) => up((c) => void (c.cities[k] = e.target.value.split(",").map((s) => s.trim()).filter(Boolean)))}
                />
              </Field>
            ))}
          </div>
        </Section>

        <Section title={`Search queries (${cfg.queries.length})`}>
          <p className="mb-3 text-xs text-ink-500">Core runs every day; rotation takes turns through the cities; long-range runs weekly for events 6–12 months out. The daily search limit above caps them all.</p>
          <div className="max-h-96 overflow-y-auto">
            <table className="w-full text-left text-[13px]">
              <tbody>
                {cfg.queries.map((q, i) => (
                  <tr key={i} className="border-b border-ink-100 last:border-0">
                    <td className="py-1.5 pr-3 text-ink-800">{q.text}</td>
                    <td className="py-1.5 pr-3 text-xs text-ink-500">{CATEGORY_LABELS[q.category] ?? q.category}</td>
                    <td className="py-1.5 pr-3">
                      <select className="field-input py-1 text-xs" disabled={ro} value={q.tier} onChange={(e) => up((c) => void (c.queries[i].tier = e.target.value as Tier))}>
                        <option value="core">Core (daily)</option>
                        <option value="rotation">Rotation</option>
                        <option value="long">Long-range (weekly)</option>
                      </select>
                    </td>
                    {!ro && (
                      <td className="py-1.5 text-right">
                        <button className="text-xs text-ink-400 hover:text-red-600" onClick={() => up((c) => void c.queries.splice(i, 1))}>
                          Remove
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!ro && (
            <div className="mt-3 flex flex-wrap gap-2">
              <input className="field-input min-w-[260px] flex-1" placeholder="New query, e.g. wealth management summit Pune 2027" value={newQuery.text} onChange={(e) => setNewQuery((q) => ({ ...q, text: e.target.value }))} />
              <select className="field-input w-auto" value={newQuery.category} onChange={(e) => setNewQuery((q) => ({ ...q, category: e.target.value }))}>
                {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
              <select className="field-input w-auto" value={newQuery.tier} onChange={(e) => setNewQuery((q) => ({ ...q, tier: e.target.value as Tier }))}>
                <option value="core">Core</option>
                <option value="rotation">Rotation</option>
                <option value="long">Long-range</option>
              </select>
              <Button
                disabled={newQuery.text.trim().length < 3}
                onClick={() => {
                  up((c) => void c.queries.push({ ...newQuery, text: newQuery.text.trim() }));
                  setNewQuery((q) => ({ ...q, text: "" }));
                }}
              >
                Add query
              </Button>
            </div>
          )}
        </Section>

        <Section title="AI suggestions">
          {data.suggestions?.output.queries?.length ? (
            <>
              <p className="mb-3 text-xs text-ink-500">
                From the weekly review on {fmtWhen(data.suggestions.createdAt)}. Suggested sources appear as “proposed” under Sources & Search Runs.
              </p>
              <ul className="divide-y divide-ink-100 text-[13px]">
                {data.suggestions.output.queries.map((q) => {
                  const added = cfg.queries.some((x) => x.text.toLowerCase() === q.text.toLowerCase());
                  return (
                    <li key={q.text} className="flex items-start gap-3 py-2">
                      <div className="flex-1">
                        <p className="text-ink-900">{q.text}</p>
                        <p className="text-xs text-ink-500">{q.rationale}</p>
                      </div>
                      {!ro &&
                        (added ? (
                          <span className="text-xs text-olive-600">Added</span>
                        ) : (
                          <Button
                            variant="ghost"
                            onClick={() => {
                              const next = structuredClone(cfg);
                              next.queries.push({ text: q.text, category: CATEGORY_LABELS[q.category] ? q.category : "other", tier: "rotation" });
                              setCfg(next);
                              save(next);
                            }}
                          >
                            Approve
                          </Button>
                        ))}
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <EmptyState>No suggestions yet — the weekly run proposes new queries and sources.</EmptyState>
          )}
        </Section>

        <Section title="AI models">
          <p className="text-[13px] text-ink-600">
            Search: <b>{cfg.models.search}</b> · Reading pages: <b>{cfg.models.extraction}</b> · Scoring and briefs: <b>{cfg.models.scoring}</b>. Costs go to the shared monthly AI budget.
          </p>
          {!ro && (
            <Button className="mt-3" variant="ghost" onClick={() => confirm("Reset every Expo setting to the defaults (you still need to Save)?") && setCfg(structuredClone(data.defaults))}>
              Reset all to defaults
            </Button>
          )}
        </Section>
      </div>
    </ExpoShell>
  );
}
