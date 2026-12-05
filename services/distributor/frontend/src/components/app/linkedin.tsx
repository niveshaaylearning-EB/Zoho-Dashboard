"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Search, Trash2, UserSearch, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Empty, ExternalLink, fmtDate } from "@/components/app/bits";
import { ApiError, api } from "@/lib/api";

export type LinkedInPerson = {
  id: number;
  name: string;
  title: string | null;
  group: string | null;
  group_label: string;
  priority: number | null;
  note: string | null;
  profile_url: string | null;
  source: string | null;
  added_at: string;
  status: string;
};
export type LinkedInCandidate = {
  name: string;
  url: string;
  company_id: string | null;
  location: string | null;
  industry: string | null;
  followers: number | null;
  score: number;
  signals: string[];
};
export type LinkedInBlock = {
  url: string | null;
  status: "found" | "manual" | "ambiguous" | "not_found" | null;
  company_id: string | null;
  candidates: LinkedInCandidate[];
  decided_by: string | null;
  claude_pick: string | null;
  checked_at: string | null;
  people_at: string | null;
  people: LinkedInPerson[];
  looks_individual: boolean;
};
type Status = {
  configured: boolean;
  enabled: boolean;
  claude: boolean;
  groups: { key: string; label: string; titles: string[] }[];
  people_per_firm: number;
  max_people_limit: number;
  budget: { month_used_usd: number; month_cap_usd: number; remaining_usd: number } | null;
  budget_error: string | null;
};

// Most a run can cost (same figures the server sizes its hard per-run caps with).
const COMPANY_SEARCH_MAX = 0.002 + 0.002 * 5;
const peopleMax = (n: number) => 0.02 + 0.003 * n;
const usd = (v: number, d = 3) => `$${v.toFixed(d)}`;

const SIGNAL_LABEL: Record<string, string> = {
  same_name: "same name",
  similar_name: "similar name",
  website_matches_page: "website matches",
  same_city: "same city",
  financial_industry: "financial services",
};
const GROUP_TONE: Record<string, string> = {
  owners: "border-chart-1/40 bg-chart-1/10",
  sales: "border-chart-2/40 bg-chart-2/10",
  investment: "border-chart-3/40 bg-chart-3/10",
  wealth: "border-chart-4/40 bg-chart-4/10",
};

function useLinkedInStatus() {
  const [status, setStatus] = useState<Status | null>(null);
  const reload = useCallback(() => {
    api<Status>("/linkedin/status").then(setStatus).catch(() => setStatus(null));
  }, []);
  useEffect(reload, [reload]);
  return { status, reload };
}

function BudgetLine({ status }: { status: Status | null }) {
  if (!status) return null;
  if (!status.configured) return <p className="text-xs text-status-critical">LinkedIn search isn&apos;t set up (no Apify key).</p>;
  if (!status.enabled) return <p className="text-xs text-status-warning">LinkedIn via Apify is switched off in Settings → Data sources.</p>;
  if (!status.budget) return <p className="text-xs text-muted-foreground">Apify spend: unavailable {status.budget_error && `(${status.budget_error})`}</p>;
  const b = status.budget;
  return (
    <p className="text-xs text-muted-foreground">
      Apify this month: <span className="tabular-nums">{usd(b.month_used_usd, 2)}</span> of <span className="tabular-nums">{usd(b.month_cap_usd, 2)}</span> used
      {" · "}
      <span className="tabular-nums">{usd(b.remaining_usd, 2)}</span> left
    </p>
  );
}

function GroupPicker({ status, groups, setGroups }: { status: Status | null; groups: string[]; setGroups: (g: string[]) => void }) {
  return (
    <div className="space-y-1.5">
      <Label>Roles to look for</Label>
      {(status?.groups ?? []).map((g) => (
        <label key={g.key} className="flex items-start gap-2 text-sm" title={g.titles.join(", ")}>
          <Checkbox className="mt-0.5" checked={groups.includes(g.key)}
            onCheckedChange={(v) => setGroups(v ? [...groups, g.key] : groups.filter((x) => x !== g.key))} />
          <span>{g.label}</span>
        </label>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Prospect page: the firm's people

export function LinkedInPeople({ orgId, data, canRun, canDelete, onChanged }: {
  orgId: number | string;
  data: LinkedInBlock;
  canRun: boolean;
  canDelete: boolean;
  onChanged: () => void;
}) {
  const { status, reload } = useLinkedInStatus();
  const [groups, setGroups] = useState<string[]>(["owners", "sales", "investment", "wealth"]);
  const [maxPeople, setMaxPeople] = useState("8");
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [paste, setPaste] = useState("");
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (status) setMaxPeople(String(status.people_per_firm));
  }, [status]);

  const ready = !!status?.configured && !!status?.enabled;
  const n = Math.min(Math.max(Number(maxPeople) || 8, 1), status?.max_people_limit ?? 25);
  const needsChoice = !data.url && (data.status === "ambiguous" || data.status === "not_found");
  const maxCost = peopleMax(n) + (data.url ? 0 : COMPANY_SEARCH_MAX);

  async function run(label: string, fn: () => Promise<void>) {
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
      onChanged();
      reload();
    }
  }

  const findPeople = (force = false): Promise<void> =>
    run("people", async () => {
      try {
        const r = await api<{ result: { status: string; message: string; cost_usd: number } }>(`/prospects/${orgId}/linkedin/people`, {
          method: "POST",
          json: { groups, max_people: n, force },
        });
        const msg = `${r.result.message} · cost ${usd(r.result.cost_usd)}`;
        setResult(msg);
        if (r.result.status === "done") toast.success("LinkedIn search finished");
        else toast.message(r.result.message);
      } catch (e) {
        if (e instanceof ApiError && e.status === 409 && !force && e.message.includes("already searched")) {
          if (confirm(`${e.message}\n\nThis can cost up to ${usd(peopleMax(n))}.`)) {
            setBusy(null);
            await findPeople(true);
          }
          return;
        }
        throw e;
      }
    });

  const setCompany = (url: string | null, ok: string) =>
    run("company", async () => {
      await api(`/prospects/${orgId}/linkedin/company`, { method: "POST", json: { url } });
      toast.success(ok);
      setPaste("");
      setEditing(false);
    });

  const searchCompany = () =>
    run("find-company", async () => {
      const r = await api<{ status: string; cost_usd: number }>(`/prospects/${orgId}/linkedin/find-company`, { method: "POST" });
      toast.message(
        r.status === "found" ? "Found the firm's LinkedIn page" : r.status === "ambiguous" ? "Several pages could match: choose one" : "No LinkedIn page found",
      );
    });

  const del = (p: LinkedInPerson) => {
    if (!confirm(`Remove ${p.name} from this firm's contacts?`)) return;
    run("delete", async () => {
      await api(`/contacts/${p.id}`, { method: "DELETE" });
      toast.success("Removed");
    });
  };

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Users className="size-4" /> People to approach</CardTitle>
          <CardDescription>
            Relevant people currently at this firm, from LinkedIn, in the order to approach them.
            {data.people_at && <> Last searched {fmtDate(data.people_at, true)}.</>}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {data.people.length ? (
            data.people.map((p, i) => (
              <div key={p.id} className="flex items-start gap-3 rounded-lg border p-2.5">
                <div className="w-6 shrink-0 pt-0.5 text-center font-mono text-xs text-muted-foreground" title="Approach order">
                  {p.priority ?? i + 1}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-medium">{p.name}</span>
                    <span className={`rounded-md border px-1.5 py-0.5 text-[11px] ${GROUP_TONE[p.group ?? ""] ?? ""}`}>{p.group_label}</span>
                  </div>
                  {p.title && <div className="text-muted-foreground">{p.title}</div>}
                  {p.note && <div className="mt-0.5 text-xs text-muted-foreground italic">{p.note}</div>}
                  <div className="mt-1 text-xs">
                    <ExternalLink href={p.profile_url}>LinkedIn profile</ExternalLink>
                  </div>
                </div>
                {canDelete && (
                  <Button size="icon-xs" variant="ghost" title="Remove" disabled={!!busy} onClick={() => del(p)}>
                    <Trash2 />
                  </Button>
                )}
              </div>
            ))
          ) : (
            <Empty>
              {data.people_at ? "No one in the chosen roles was found at this firm on LinkedIn." : "Not searched yet."}
            </Empty>
          )}
          {result && <p className="rounded-md bg-muted p-2 text-xs">{result}</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><UserSearch className="size-4" /> Find people on LinkedIn</CardTitle>
          <CardDescription>
            Finds the firm&apos;s LinkedIn page, then people whose current title there is in the chosen roles.
            {status?.claude ? " Claude checks the page match and ranks who to approach (it sees titles, never names)." : ""}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <div className="space-y-1.5">
            <Label>Company page</Label>
            {data.url && !editing ? (
              <div>
                <ExternalLink href={data.url}>{data.url.replace(/^https:\/\/www\./, "")}</ExternalLink>
                <div className="text-xs text-muted-foreground">
                  {data.status === "manual" ? "Set by a team member" : "Matched automatically"}
                  {data.decided_by && data.status !== "manual" && <> · {data.decided_by}</>}
                </div>
                {canRun && (
                  <div className="mt-1.5 flex gap-1.5">
                    <Button size="xs" variant="outline" disabled={!!busy} onClick={() => setEditing(true)}>Change</Button>
                    <Button size="xs" variant="ghost" disabled={!!busy} onClick={() => setCompany(null, "Page cleared")}>Clear</Button>
                  </div>
                )}
              </div>
            ) : (
              <>
                {data.status === "ambiguous" && !editing && (
                  <p className="text-xs text-status-warning">Several pages could be this firm: choose the right one.</p>
                )}
                {data.status === "not_found" && !editing && <p className="text-xs text-muted-foreground">No LinkedIn page was found for this firm.</p>}
                {!data.status && !editing && (
                  <p className="text-xs text-muted-foreground">
                    {data.looks_individual
                      ? "This looks like an individual ARN holder, so there's no company page to search. Paste one if it exists."
                      : "Not searched yet: the people search finds it first."}
                  </p>
                )}
                {data.decided_by && data.status === "ambiguous" && <p className="text-xs text-muted-foreground">{data.decided_by}</p>}
              </>
            )}

            {!data.url && data.candidates.length > 0 && (
              <ul className="space-y-1.5">
                {data.candidates.map((c) => (
                  <li key={c.url} className={`rounded-md border p-2 ${data.claude_pick === c.url ? "border-primary/50" : ""}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <ExternalLink href={c.url}>{c.name || c.url}</ExternalLink>
                        <div className="text-xs text-muted-foreground">
                          {[c.location, c.industry, c.followers != null ? `${c.followers} followers` : null].filter(Boolean).join(" · ")}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {c.signals.map((s) => SIGNAL_LABEL[s] ?? s).join(", ") || "no matching signals"}
                          {data.claude_pick === c.url && <span className="text-primary"> · Claude&apos;s pick</span>}
                        </div>
                      </div>
                      {canRun && (
                        <Button size="xs" variant="outline" disabled={!!busy} onClick={() => setCompany(c.url, "Page set")}>This one</Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {canRun && (!data.url || editing) && (
              <div className="flex gap-1.5">
                <Input placeholder="https://www.linkedin.com/company/…" value={paste} onChange={(e) => setPaste(e.target.value)} />
                <Button size="sm" variant="outline" disabled={!!busy || !paste.trim()} onClick={() => setCompany(paste.trim(), "Page set")}>Save</Button>
                {editing && <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>}
              </div>
            )}
            {canRun && ready && (data.status === "ambiguous" || data.status === "not_found") && (
              <Button size="xs" variant="ghost" disabled={!!busy} onClick={searchCompany}>
                {busy === "find-company" ? <Loader2 className="animate-spin" /> : <Search />} Search for the page again (≤ {usd(COMPANY_SEARCH_MAX)})
              </Button>
            )}
          </div>

          {canRun ? (
            <>
              <GroupPicker status={status} groups={groups} setGroups={setGroups} />
              <div className="space-y-1">
                <Label htmlFor="li-max">Most people to fetch</Label>
                <Input id="li-max" type="number" min={1} max={status?.max_people_limit ?? 25} value={maxPeople} onChange={(e) => setMaxPeople(e.target.value)} className="w-24" />
              </div>
              <div className="space-y-1.5 border-t pt-3">
                <Button className="w-full" disabled={!ready || !!busy || !groups.length || needsChoice} onClick={() => findPeople()}>
                  {busy === "people" ? <><Loader2 className="animate-spin" /> Searching LinkedIn… (up to a minute)</> : <><UserSearch /> Find people on LinkedIn</>}
                </Button>
                <p className="text-xs text-muted-foreground">
                  {needsChoice ? "Choose or paste the firm's page first." : <>Costs at most <span className="tabular-nums">{usd(maxCost)}</span>, usually less.</>}
                </p>
                <BudgetLine status={status} />
              </div>
            </>
          ) : (
            <>
              <p className="text-xs text-muted-foreground">Only managers and admins can run LinkedIn searches (they&apos;re paid).</p>
              <BudgetLine status={status} />
            </>
          )}
          <p className="border-t pt-3 text-[11px] text-muted-foreground">
            Kept: name, current title, profile link and city. No emails, phones or photos. Remove anyone on request.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Discovery page: a batch for the top firms, within a spend limit

const PRIORITIES = ["High Priority", "Medium Priority", "Low Priority"];

export function LinkedInBatch({ scope, canRun, onStart }: {
  scope: { city_ids?: number[]; category?: string };
  canRun: boolean;
  onStart: (params: Record<string, unknown>) => void;
}) {
  const { status } = useLinkedInStatus();
  const [priorities, setPriorities] = useState<string[]>(["High Priority", "Medium Priority"]);
  const [groups, setGroups] = useState<string[]>(["owners", "sales", "investment", "wealth"]);
  const [maxFirms, setMaxFirms] = useState("10");
  const [perFirm, setPerFirm] = useState("8");
  const [budget, setBudget] = useState("0.50");
  const [onlyNew, setOnlyNew] = useState(true);

  const n = Math.min(Math.max(Number(perFirm) || 8, 1), 25);
  const firms = Math.max(Number(maxFirms) || 0, 0);
  const limit = Math.max(Number(budget) || 0, 0);
  const worst = COMPANY_SEARCH_MAX + peopleMax(n);
  const coverable = Math.min(firms, Math.floor(limit / worst));
  const ready = !!status?.configured && !!status?.enabled;
  const tooMuch = !!status?.budget && limit > status.budget.remaining_usd;

  return (
    <Card className="mb-4">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><UserSearch className="size-4" /> Find people on LinkedIn (batch)</CardTitle>
        <CardDescription>
          For the best-scored firms in the job scope above: finds each firm&apos;s LinkedIn page and the people in the chosen roles, ranked by
          Claude. Firms whose page can&apos;t be matched with confidence are left for someone to choose on the firm&apos;s page; individual ARN
          holders are skipped. Stops before the spend limit is passed.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm md:grid-cols-3">
        <div className="space-y-1.5">
          <Label>Firms</Label>
          {PRIORITIES.map((p) => (
            <label key={p} className="flex items-center gap-2">
              <Checkbox checked={priorities.includes(p)} onCheckedChange={(v) => setPriorities((s) => (v ? [...s, p] : s.filter((x) => x !== p)))} /> {p}
            </label>
          ))}
          <label className="flex items-center gap-2">
            <Checkbox checked={onlyNew} onCheckedChange={(v) => setOnlyNew(!!v)} /> Only firms not searched yet
          </label>
        </div>
        <GroupPicker status={status} groups={groups} setGroups={setGroups} />
        <div className="space-y-2">
          <div className="grid grid-cols-3 gap-2">
            <div className="space-y-1">
              <Label htmlFor="lb-firms">Most firms</Label>
              <Input id="lb-firms" type="number" min={1} max={500} value={maxFirms} onChange={(e) => setMaxFirms(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="lb-per">People each</Label>
              <Input id="lb-per" type="number" min={1} max={25} value={perFirm} onChange={(e) => setPerFirm(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="lb-budget">Limit ($)</Label>
              <Input id="lb-budget" type="number" min={0.05} max={50} step={0.05} value={budget} onChange={(e) => setBudget(e.target.value)} />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Up to <span className="tabular-nums">{usd(worst)}</span> a firm, so this limit covers at least <span className="tabular-nums">{coverable}</span> of {firms} firms
            (usually more: most runs cost less than the most).
          </p>
          <BudgetLine status={status} />
          {tooMuch && <p className="text-xs text-status-warning">The limit is more than this month&apos;s Apify budget has left; the batch will stop when that runs out.</p>}
          {canRun ? (
            <Button
              disabled={!ready || !priorities.length || !groups.length || !firms || limit < 0.05}
              onClick={() =>
                onStart({
                  ...scope,
                  priorities,
                  groups,
                  max_firms: firms,
                  max_people_per_firm: n,
                  budget_usd: limit,
                  only_without_people: onlyNew,
                })
              }
            >
              <UserSearch /> Start LinkedIn batch
            </Button>
          ) : (
            <p className="text-xs text-muted-foreground">Only managers and admins can start jobs.</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
