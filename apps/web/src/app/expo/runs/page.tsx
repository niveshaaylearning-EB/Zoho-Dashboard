"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/apiClient";
import { Banner, Button, EmptyState, Field, Section } from "@/components/ui";
import { ExpoShell, Kpi, fmtWhen, inr, useLoad } from "@/components/expo";
import type { ExpoRun, ExpoSource } from "@/lib/expoTypes";

interface RunsResponse {
  runs: ExpoRun[];
  queries: { id: string; runId: string; queryText: string; city: string | null; resultsCount: number; newCandidates: number; status: string; error: string | null; costInr: number; executedAt: string }[];
  metrics: { searchesToday: number; searchesPerDay: number; monthSpendInr: number; verifiedThisMonth: number; highScoreThisMonth: number; costPerVerifiedEvent: number | null; costPerHighScore: number | null; duplicateRate: number; pages: { status: string; n: number }[] };
  providerHealth: { search: string; failedRecentSearches: number; aiBudgetOk: boolean };
  running: string | null;
}
interface Preview {
  searchesLeftToday: number;
  searches: number;
  maxPages: number;
  estimateInr: { low: number; high: number };
  aiBudgetOk: boolean;
  running: string | null;
}

const RUN_TYPES: { type: string; label: string; desc: string; paid: boolean }[] = [
  { type: "monitor", label: "Check sources", desc: "Reads the source list below for new events. No web searches.", paid: false },
  { type: "reverify", label: "Re-verify upcoming", desc: "Re-reads official pages of upcoming events to catch date or venue changes.", paid: false },
  { type: "deadline", label: "Deadline check", desc: "Alerts for deadlines and events coming up soon. Free.", paid: false },
  { type: "rescore", label: "Rescore changed events", desc: "Rescores events whose facts changed since they were scored.", paid: true },
];

export default function RunsPage() {
  const { data, error, reload } = useLoad<RunsResponse>("/api/expo/runs");
  const sources = useLoad<{ sources: ExpoSource[] }>("/api/expo/sources");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [msg, setMsg] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [openRun, setOpenRun] = useState<string | null>(null);
  const [newSource, setNewSource] = useState({ name: "", url: "", sourceType: "organizer", method: "page" });
  const [isAdmin, setIsAdmin] = useState(false);

  useEffect(() => {
    api.get<{ canEdit: boolean }>("/api/expo/settings").then((d) => setIsAdmin(d.canEdit)).catch(() => {});
  }, []);

  // While a run is going, refresh every 5 seconds.
  useEffect(() => {
    if (!data?.running) return;
    const t = setInterval(reload, 5000);
    return () => clearInterval(t);
  }, [data?.running, reload]);

  async function act(key: string, fn: () => Promise<unknown>, ok?: string) {
    setBusy(key);
    setMsg(null);
    try {
      await fn();
      if (ok) setMsg({ tone: "success", text: ok });
      reload();
      sources.reload();
    } catch (err) {
      setMsg({ tone: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  const m = data?.metrics;
  const run = data?.runs.find((r) => r.id === openRun);

  return (
    <ExpoShell title="Sources & Search Runs" description="Run discovery, add a link by hand, manage the sources the system watches, and see what each run did and cost.">
      {(error || msg) && <Banner tone={msg?.tone ?? "error"}>{msg?.text ?? error}</Banner>}

      {data && m && (
        <div className="mb-8 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <Kpi label="Searches today" value={`${m.searchesToday} / ${m.searchesPerDay}`} />
          <Kpi label="Expo AI spend this month" value={inr(m.monthSpendInr)} />
          <Kpi label="Verified this month" value={m.verifiedThisMonth} />
          <Kpi label="Cost per verified event" value={m.costPerVerifiedEvent == null ? "—" : inr(m.costPerVerifiedEvent)} />
          <Kpi label="Cost per high-score event" value={m.costPerHighScore == null ? "—" : inr(m.costPerHighScore)} />
          <Kpi
            label="Search health"
            value={data.providerHealth.search === "ok" ? "OK" : data.providerHealth.search === "degraded" ? "Degraded" : "Failing"}
            tone={data.providerHealth.search === "ok" ? "text-olive-600" : "text-red-600"}
          />
        </div>
      )}
      {data && !data.providerHealth.aiBudgetOk && <Banner>This month&apos;s AI budget is reached — runs that use AI are paused. See AI budget.</Banner>}

      <div className="grid gap-8 lg:grid-cols-2 [&>section]:border-t-0 [&>section]:pt-0">
        <Section title="Run discovery">
          {!preview ? (
            <Button variant="primary" busy={busy === "preview"} disabled={!!data?.running} onClick={() => act("preview", async () => setPreview(await api.get<Preview>("/api/expo/runs-preview")))}>
              {data?.running ? "A run is in progress…" : "Run discovery now"}
            </Button>
          ) : (
            <div className="rounded-md border border-ink-150 px-4 py-3 text-sm">
              {preview.searches === 0 ? (
                <p className="text-ink-600">Today&apos;s search allowance is used up ({m?.searchesPerDay}/day). It resets at midnight IST; the limit is in Settings.</p>
              ) : (
                <>
                  <p className="text-ink-800">
                    This will run <b>{preview.searches}</b> web searches and read up to <b>{preview.maxPages}</b> pages.
                  </p>
                  <p className="mt-1 text-ink-500">
                    Estimated cost {inr(preview.estimateInr.low)}–{inr(preview.estimateInr.high)}, from the shared AI budget. {preview.searchesLeftToday} searches left today.
                  </p>
                  <div className="mt-3 flex gap-2">
                    <Button variant="primary" busy={busy === "run"} onClick={() => act("run", () => api.post("/api/expo/runs", { type: "manual" }), "Run started. This page refreshes while it works.").then(() => setPreview(null))}>
                      Start
                    </Button>
                    <Button variant="ghost" onClick={() => setPreview(null)}>
                      Cancel
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}
          <div className="mt-5 space-y-2">
            {RUN_TYPES.map((r) => (
              <div key={r.type} className="flex items-center justify-between gap-4 text-[13px]">
                <div>
                  <p className="text-ink-800">{r.label}</p>
                  <p className="text-xs text-ink-400">{r.desc}</p>
                </div>
                <Button disabled={!!data?.running} busy={busy === r.type} onClick={() => act(r.type, () => api.post("/api/expo/runs", { type: r.type }), "Run started.")}>
                  Run
                </Button>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Add an event by link">
          <p className="mb-3 text-xs text-ink-500">Found an event yourself? Paste its page. It&apos;s read, verified, de-duplicated and scored like anything else (about ₹1–4).</p>
          <form
            className="flex gap-2"
            onSubmit={(ev) => {
              ev.preventDefault();
              act("url", () => api.post("/api/expo/submit", { url: url.trim() }), "Link submitted — it appears in the Radar when done.").then(() => setUrl(""));
            }}
          >
            <input className="field-input" placeholder="https://…" value={url} onChange={(ev) => setUrl(ev.target.value)} />
            <Button variant="primary" type="submit" busy={busy === "url"} disabled={!url.trim() || !!data?.running}>
              Submit
            </Button>
          </form>
        </Section>
      </div>

      <div className="mt-8 space-y-8">
        <Section title="Runs">
          {!data ? (
            <EmptyState>Loading…</EmptyState>
          ) : data.runs.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className="border-b border-ink-150 text-[11px] uppercase tracking-wider text-ink-400">
                    <th className="py-2 pr-3 font-medium">Started</th>
                    <th className="py-2 pr-3 font-medium">Type</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 pr-3 text-right font-medium">Searches</th>
                    <th className="py-2 pr-3 text-right font-medium">Results</th>
                    <th className="py-2 pr-3 text-right font-medium">Read</th>
                    <th className="py-2 pr-3 text-right font-medium">New</th>
                    <th className="py-2 pr-3 text-right font-medium">Updated</th>
                    <th className="py-2 pr-3 text-right font-medium">Cost</th>
                    <th className="py-2" />
                  </tr>
                </thead>
                <tbody>
                  {data.runs.map((r) => (
                    <tr key={r.id} className="border-b border-ink-100 last:border-0">
                      <td className="whitespace-nowrap py-2 pr-3 text-ink-600">{fmtWhen(r.startedAt)}</td>
                      <td className="py-2 pr-3">{r.runType.replace("_", " ")}</td>
                      <td className={`py-2 pr-3 ${r.status === "FAILED" ? "text-red-600" : r.status === "RUNNING" ? "text-navy-500" : "text-ink-600"}`}>{r.status.toLowerCase()}</td>
                      <td className="py-2 pr-3 text-right">{r.queryCount}</td>
                      <td className="py-2 pr-3 text-right">{r.resultsCount}</td>
                      <td className="py-2 pr-3 text-right">{r.extractedCount}</td>
                      <td className="py-2 pr-3 text-right">{r.newEventsCount}</td>
                      <td className="py-2 pr-3 text-right">{r.updatedCount}</td>
                      <td className="py-2 pr-3 text-right">{inr(r.searchCostInr + r.aiCostInr)}</td>
                      <td className="py-2 text-right">
                        <button className="text-xs text-navy-500 hover:underline" onClick={() => setOpenRun(openRun === r.id ? null : r.id)}>
                          {openRun === r.id ? "Hide log" : "Log"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState>No runs yet.</EmptyState>
          )}
          {run && (
            <div className="mt-4 rounded-md border border-ink-150 bg-ink-50 px-4 py-3">
              <p className="section-label mb-2">Run log</p>
              <pre className="max-h-80 overflow-auto whitespace-pre-wrap text-xs text-ink-700">{run.log.join("\n") || "No log lines."}</pre>
              {!!run.errors.length && <p className="mt-2 text-xs text-red-600">{run.errors.join(" · ")}</p>}
              <p className="mt-3 section-label">Searches in this run</p>
              <ul className="mt-1 text-xs text-ink-600">
                {data!.queries
                  .filter((q) => q.runId === run.id)
                  .map((q) => (
                    <li key={q.id}>
                      {q.status === "FAILED" ? "✕" : "✓"} {q.queryText} — {q.resultsCount} results, {q.newCandidates} new {q.error && <span className="text-red-600">({q.error})</span>}
                    </li>
                  ))}
              </ul>
            </div>
          )}
        </Section>

        <Section title="Sources watched">
          <p className="mb-3 text-xs text-ink-500">
            Event listing pages the system checks regularly — free, no web search needed. {isAdmin ? "You can approve, pause or remove sources." : "You can propose a source; the admin approves it."}
          </p>
          {sources.data?.sources.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className="border-b border-ink-150 text-[11px] uppercase tracking-wider text-ink-400">
                    <th className="py-2 pr-3 font-medium">Source</th>
                    <th className="py-2 pr-3 font-medium">Type</th>
                    <th className="py-2 pr-3 font-medium">Every</th>
                    <th className="py-2 pr-3 font-medium">Last checked</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    {isAdmin && <th className="py-2" />}
                  </tr>
                </thead>
                <tbody>
                  {sources.data.sources.map((s) => (
                    <tr key={s.id} className="border-b border-ink-100 align-top last:border-0">
                      <td className="py-2 pr-3">
                        <a href={s.url} target="_blank" rel="noopener noreferrer" className="text-ink-900 hover:underline">
                          {s.name}
                        </a>
                        {s.lastError && <p className="text-xs text-red-600">{s.lastError}</p>}
                      </td>
                      <td className="py-2 pr-3 text-ink-500">
                        {s.sourceType} · {s.method}
                      </td>
                      <td className="py-2 pr-3 text-ink-500">{s.cadenceDays}d</td>
                      <td className="whitespace-nowrap py-2 pr-3 text-ink-500">{fmtWhen(s.lastCheckedAt)}</td>
                      <td className={`py-2 pr-3 ${s.status === "ACTIVE" ? "text-olive-600" : s.status === "PROPOSED" ? "text-gold-600" : "text-ink-400"}`}>{s.status.toLowerCase()}</td>
                      {isAdmin && (
                        <td className="whitespace-nowrap py-2 text-right">
                          {s.status !== "ACTIVE" && (
                            <Button variant="ghost" onClick={() => act(`s${s.id}`, () => api.patch(`/api/expo/sources/${s.id}`, { status: "ACTIVE" }))}>
                              {s.status === "PROPOSED" ? "Approve" : "Resume"}
                            </Button>
                          )}
                          {s.status === "ACTIVE" && (
                            <Button variant="ghost" onClick={() => act(`s${s.id}`, () => api.patch(`/api/expo/sources/${s.id}`, { status: "PAUSED" }))}>
                              Pause
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            onClick={() => {
                              if (confirm(`Remove ${s.name}?`)) act(`s${s.id}`, () => api.delete(`/api/expo/sources/${s.id}`));
                            }}
                          >
                            Remove
                          </Button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState>No sources yet.</EmptyState>
          )}
          <form
            className="mt-4 grid gap-2 md:grid-cols-[1fr_1.5fr_auto_auto_auto]"
            onSubmit={(ev) => {
              ev.preventDefault();
              act("source", () => api.post("/api/expo/sources", newSource), isAdmin ? "Source added." : "Source proposed — the admin will review it.").then(() =>
                setNewSource({ name: "", url: "", sourceType: "organizer", method: "page" }),
              );
            }}
          >
            <Field label="Name">
              <input className="field-input" value={newSource.name} onChange={(ev) => setNewSource((s) => ({ ...s, name: ev.target.value }))} />
            </Field>
            <Field label="Events page URL">
              <input className="field-input" value={newSource.url} onChange={(ev) => setNewSource((s) => ({ ...s, url: ev.target.value }))} placeholder="https://…/events" />
            </Field>
            <Field label="Type">
              <select className="field-input" value={newSource.sourceType} onChange={(ev) => setNewSource((s) => ({ ...s, sourceType: ev.target.value }))}>
                {["organizer", "association", "exchange", "platform", "news", "other"].map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </Field>
            <Field label="Read as">
              <select className="field-input" value={newSource.method} onChange={(ev) => setNewSource((s) => ({ ...s, method: ev.target.value }))}>
                <option value="page">Web page</option>
                <option value="rss">RSS feed</option>
                <option value="sitemap">Sitemap</option>
              </select>
            </Field>
            <div className="flex items-end">
              <Button type="submit" busy={busy === "source"} disabled={!newSource.name.trim() || !newSource.url.trim()}>
                {isAdmin ? "Add" : "Propose"}
              </Button>
            </div>
          </form>
        </Section>
      </div>
    </ExpoShell>
  );
}
