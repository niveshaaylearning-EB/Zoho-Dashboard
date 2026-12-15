"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Pause, Play, Square, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { NativeSelect, PageHeader, StatusBadge, fmtDate } from "@/components/app/bits";
import { hasRole, useCurrentUser } from "@/components/app/shell";
import { LinkedInBatch } from "@/components/app/linkedin";
import { api } from "@/lib/api";
import type { City, Job, Meta } from "@/lib/types";

type Integrations = {
  google_places: boolean;
  search_api: { provider: string; configured: boolean };
  anthropic: { configured: boolean; model: string };
  apify_linkedin?: { configured: boolean; monthly_budget_usd: number };
  email_deliverability: boolean;
  licensed_arn_feed: boolean;
  zoho_crm: boolean;
  job_backend: string;
  database: string;
};
type Quota = { provider: string; requests_today: number; cost_today_usd: number; limit: number; limit_kind: string };
type JobEvent = { id: number; level: string; source: string | null; message: string; at: string };

const JOB_LABELS: Record<string, string> = {
  discovery: "Discovery",
  enrich_websites: "Enrich business contacts (websites)",
  find_websites: "Find websites & emails (free)",
  verify_arn: "Verify ARN",
  verify_contacts: "Verify contacts",
  classify: "AI classification",
  score: "Score prospects",
  detect_duplicates: "Detect duplicates",
  purge_expired_places: "Purge expired Places data",
  retention: "Retention policy",
  linkedin_people: "Find people on LinkedIn",
};

export default function DiscoveryPage() {
  const user = useCurrentUser();
  const canRun = hasRole(user, "manager");
  const [cities, setCities] = useState<City[]>([]);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [integrations, setIntegrations] = useState<Integrations | null>(null);
  const [quotas, setQuotas] = useState<Quota[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [cityIds, setCityIds] = useState<number[]>([]);
  const [category, setCategory] = useState("");
  const [target, setTarget] = useState("");
  const [sources, setSources] = useState<string[]>(["google_places"]);
  const [maxPages, setMaxPages] = useState("3");
  const [enrichInline, setEnrichInline] = useState(false);
  const [useAi, setUseAi] = useState(true);
  const [deliverability, setDeliverability] = useState(false);
  const [limit, setLimit] = useState("");
  const [openJob, setOpenJob] = useState<number | null>(null);

  const refresh = useCallback(() => {
    api<Job[]>("/jobs").then(setJobs);
    api<Quota[]>("/quotas").then(setQuotas);
  }, []);

  useEffect(() => {
    api<City[]>("/cities").then(setCities);
    api<Meta>("/prospects/meta").then(setMeta);
    api<Integrations>("/integrations").then(setIntegrations);
    refresh();
  }, [refresh]);

  const anyActive = jobs.some((j) => ["queued", "running", "pause_requested", "stop_requested"].includes(j.status));
  useEffect(() => {
    if (!anyActive) return;
    const t = setInterval(refresh, 3000);
    return () => clearInterval(t);
  }, [anyActive, refresh]);

  async function start(job_type: string, params: Record<string, unknown>) {
    try {
      const j = await api<Job>("/jobs", { method: "POST", json: { job_type, params } });
      toast.success(`${JOB_LABELS[job_type]} job #${j.id} started`);
      refresh();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  async function control(id: number, action: string) {
    try {
      await api(`/jobs/${id}/${action}`, { method: "POST" });
      refresh();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  const scope = {
    ...(cityIds.length ? { city_ids: cityIds } : {}),
    ...(category ? { category } : {}),
    ...(limit ? { limit: Number(limit) } : {}),
  };

  return (
    <>
      <PageHeader
        title="Discovery Control Center"
        description="Run discovery and verification as background jobs. Progress shows units actually completed — there are no simulated percentages. Sources without credentials are reported as errors, never faked."
        actions={<Button variant="outline" size="sm" onClick={refresh}><RefreshCw /> Refresh</Button>}
      />

      <div className="mb-4 grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader>
            <CardTitle>Job scope</CardTitle>
            <CardDescription>Applies to the actions below. Leave cities empty for all active metros.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            <div>
              <Label className="mb-2">Cities</Label>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {cities.filter((c) => c.is_active).map((c) => (
                  <label key={c.id} className="flex items-center gap-1.5">
                    <Checkbox checked={cityIds.includes(c.id)} onCheckedChange={(v) => setCityIds((s) => (v ? [...s, c.id] : s.filter((x) => x !== c.id)))} />
                    {c.name} <span className="text-xs text-muted-foreground">({c.prospect_count}/{c.target_leads})</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-4">
              <div className="space-y-1">
                <Label>Distributor category (enrich/verify jobs)</Label>
                <NativeSelect className="w-full" value={category} onChange={setCategory} placeholder="All" options={meta?.categories ?? []} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="target">Target new leads (discovery)</Label>
                <Input id="target" type="number" min={0} placeholder="No limit" value={target} onChange={(e) => setTarget(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="pages">Max result pages per query</Label>
                <Input id="pages" type="number" min={1} max={3} value={maxPages} onChange={(e) => setMaxPages(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="limit">Max records (per-record jobs)</Label>
                <Input id="limit" type="number" min={1} placeholder="All" value={limit} onChange={(e) => setLimit(e.target.value)} />
              </div>
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              <span className="text-xs font-medium text-muted-foreground">Discovery sources:</span>
              {[["google_places", "Google Places"], ["search_api", "Search API → websites"]].map(([k, l]) => (
                <label key={k} className="flex items-center gap-1.5">
                  <Checkbox checked={sources.includes(k)} onCheckedChange={(v) => setSources((s) => (v ? [...s, k] : s.filter((x) => x !== k)))} /> {l}
                </label>
              ))}
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              <span className="text-xs font-medium text-muted-foreground">Verification requirements:</span>
              <label className="flex items-center gap-1.5"><Checkbox checked={enrichInline} onCheckedChange={(v) => setEnrichInline(!!v)} /> Crawl websites during discovery (slower)</label>
              <label className="flex items-center gap-1.5"><Checkbox checked={useAi} onCheckedChange={(v) => setUseAi(!!v)} /> Use Claude for classification</label>
              <label className="flex items-center gap-1.5"><Checkbox checked={deliverability} onCheckedChange={(v) => setDeliverability(!!v)} /> Email deliverability check (paid)</label>
            </div>
            {canRun ? (
              <div className="flex flex-wrap gap-2 border-t pt-4">
                <Button onClick={() => start("discovery", { ...scope, sources, target_leads: target ? Number(target) : 0, max_pages_per_query: Number(maxPages) || 3, enrich_inline: enrichInline })}>
                  <Play /> Start Discovery
                </Button>
                <Button variant="outline" onClick={() => start("verify_arn", scope)}>Verify ARN</Button>
                <Button variant="outline" onClick={() => start("enrich_websites", { ...scope, use_ai: useAi })}>Enrich Business Contacts</Button>
                <Button variant="outline" onClick={() => start("find_websites", scope)}
                  title="For firms with no website and no email: guesses the web address from the firm's name, accepts it only if the site shows the firm's ARN or its full name with mutual-fund wording, then reads the contact pages for emails. Free (no search API, no Claude). Each firm is tried once; individuals are skipped. About 15–20 seconds per firm.">
                  Find Websites &amp; Emails (free)
                </Button>
                <Button variant="outline" onClick={() => start("verify_contacts", { ...scope, check_deliverability: deliverability })}>Verify Contacts</Button>
                <Button variant="outline" onClick={() => start("classify", { ...scope, use_ai: useAi })}>Classify</Button>
                <Button variant="outline" onClick={() => start("score", scope)}>Score</Button>
                <Button variant="outline" onClick={() => start("detect_duplicates", cityIds.length ? { city_ids: cityIds } : {})}>Detect Duplicates</Button>
                <Link href="/exports"><Button variant="ghost">Export Results →</Button></Link>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">Only managers and admins can start jobs.</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Integrations & quotas</CardTitle>
            <CardDescription>Today&apos;s usage against configured daily limits.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {integrations && (
              <ul className="space-y-1.5">
                <IntegrationRow ok={integrations.google_places} label="Google Places API" />
                <IntegrationRow ok={integrations.search_api.configured} label={`Search API (${integrations.search_api.provider})`} />
                <IntegrationRow ok={integrations.anthropic.configured} label={`Claude (${integrations.anthropic.model})`} hint="Rules-based classifier used when off" />
                <IntegrationRow ok={integrations.licensed_arn_feed} label="Licensed ARN feed" hint="AMFI assisted import is always available" />
                {integrations.apify_linkedin && <IntegrationRow ok={integrations.apify_linkedin.configured} label={`LinkedIn via Apify ($${integrations.apify_linkedin.monthly_budget_usd}/month cap)`} />}
                <IntegrationRow ok={integrations.email_deliverability} label="Email deliverability provider" />
                <IntegrationRow ok={integrations.zoho_crm} label="Zoho CRM" />
                <li className="pt-1 text-xs text-muted-foreground">Jobs: {integrations.job_backend} · DB: {integrations.database}</li>
              </ul>
            )}
            <div className="space-y-2 border-t pt-3">
              {quotas.map((q) => {
                const used = q.limit_kind === "usd" ? q.cost_today_usd : q.requests_today;
                const pct = q.limit ? Math.min(100, (100 * used) / q.limit) : 0;
                return (
                  <div key={q.provider}>
                    <div className="flex justify-between text-xs">
                      <span>{q.provider}</span>
                      <span className="tabular-nums text-muted-foreground">
                        {q.limit_kind === "usd" ? `$${q.cost_today_usd.toFixed(2)} / $${q.limit}` : `${q.requests_today} / ${q.limit} req · $${q.cost_today_usd.toFixed(2)}`}
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted" role="meter" aria-valuenow={used} aria-valuemax={q.limit} aria-label={`${q.provider} quota`}>
                      <div className={`h-full rounded-full ${pct >= 90 ? "bg-status-critical" : "bg-chart-1"}`} style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      </div>

      <LinkedInBatch
        scope={{ ...(cityIds.length ? { city_ids: cityIds } : {}), ...(category ? { category } : {}) }}
        canRun={canRun}
        onStart={(params) => start("linkedin_people", params)}
      />

      <Card>
        <CardHeader>
          <CardTitle>Jobs</CardTitle>
          <CardDescription>{anyActive ? "Auto-refreshing every 3 seconds." : "No active jobs."}</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                {["#", "Type", "Status", "Progress (units)", "Found", "New", "Matched existing", "Errors", "API calls", "Est. cost", "Started", "Message", ""].map((h) => (
                  <th key={h} className="px-2 py-1.5 font-medium whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.id} className="border-t align-top">
                  <td className="px-2 py-1.5"><button className="font-mono text-primary hover:underline" onClick={() => setOpenJob(j.id)}>{j.id}</button></td>
                  <td className="px-2 py-1.5 whitespace-nowrap">{JOB_LABELS[j.job_type] ?? j.job_type}</td>
                  <td className="px-2 py-1.5"><StatusBadge status={j.status} /></td>
                  <td className="px-2 py-1.5 tabular-nums whitespace-nowrap">
                    {j.completed_units} / {j.total_units || "?"}
                    {j.total_units > 0 && (
                      <div className="mt-1 h-1.5 w-28 overflow-hidden rounded-full bg-muted">
                        <div className="h-full rounded-full bg-chart-1" style={{ width: `${(100 * j.completed_units) / j.total_units}%` }} />
                      </div>
                    )}
                  </td>
                  <td className="px-2 py-1.5 tabular-nums">{j.records_found}</td>
                  <td className="px-2 py-1.5 tabular-nums">{j.records_created}</td>
                  <td className="px-2 py-1.5 tabular-nums">{j.records_updated}</td>
                  <td className={`px-2 py-1.5 tabular-nums ${j.errors_count ? "text-status-critical" : ""}`}>{j.errors_count}</td>
                  <td className="px-2 py-1.5 tabular-nums">{j.api_calls}</td>
                  <td className="px-2 py-1.5 tabular-nums">${j.estimated_cost_usd.toFixed(2)}</td>
                  <td className="px-2 py-1.5 whitespace-nowrap">{fmtDate(j.started_at ?? j.created_at, true)}</td>
                  <td className="max-w-xs px-2 py-1.5 text-xs text-muted-foreground">{j.message}</td>
                  <td className="px-2 py-1.5 whitespace-nowrap">
                    {canRun && (
                      <div className="flex gap-1">
                        {["running", "queued"].includes(j.status) && <Button size="icon-xs" variant="outline" title="Pause" onClick={() => control(j.id, "pause")}><Pause /></Button>}
                        {["paused", "failed"].includes(j.status) && <Button size="icon-xs" variant="outline" title="Resume" onClick={() => control(j.id, "resume")}><Play /></Button>}
                        {["running", "queued", "paused", "pause_requested"].includes(j.status) && <Button size="icon-xs" variant="outline" title="Stop" onClick={() => control(j.id, "stop")}><Square /></Button>}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <JobSheet id={openJob} onClose={() => setOpenJob(null)} />
    </>
  );
}

function IntegrationRow({ ok, label, hint }: { ok: boolean; label: string; hint?: string }) {
  return (
    <li className="flex items-start justify-between gap-2">
      <span>
        {label}
        {!ok && hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
      <StatusBadge status={ok ? "Configured" : "Not configured"} className={ok ? "text-status-good" : ""} />
    </li>
  );
}

function JobSheet({ id, onClose }: { id: number | null; onClose: () => void }) {
  const [data, setData] = useState<{ job: Job; events: JobEvent[] } | null>(null);
  useEffect(() => {
    if (id == null) return setData(null);
    const load = () => api<{ job: Job; events: JobEvent[] }>(`/jobs/${id}`).then(setData);
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [id]);
  return (
    <Sheet open={id != null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>Job #{id} {data && `· ${JOB_LABELS[data.job.job_type] ?? data.job.job_type}`}</SheetTitle>
        </SheetHeader>
        {data && (
          <div className="space-y-3 px-4 pb-6 text-sm">
            <div className="flex flex-wrap gap-2"><StatusBadge status={data.job.status} /> <span className="text-muted-foreground">heartbeat {fmtDate(data.job.heartbeat_at, true)}</span></div>
            <pre className="overflow-x-auto rounded-lg bg-muted p-2 text-xs">{JSON.stringify({ params: data.job.params, checkpoint: data.job.checkpoint }, null, 2)}</pre>
            <div className="font-medium">Events</div>
            <ul className="space-y-1.5">
              {data.events.map((e) => (
                <li key={e.id} className="rounded-md border p-2">
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span className={e.level === "error" ? "text-status-critical" : e.level === "warning" ? "text-status-warning" : ""}>{e.level}{e.source && ` · ${e.source}`}</span>
                    <span>{fmtDate(e.at, true)}</span>
                  </div>
                  <div className="mt-0.5 whitespace-pre-wrap break-words text-xs">{e.message}</div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
