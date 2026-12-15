"use client";

import { useEffect, useMemo, useState } from "react";
import { Mail, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/app/bits";
import { DirectEmailDialog } from "@/components/app/direct-email-dialog";
import { api } from "@/lib/api";

type Candidate = { id: number; name: string; city: string | null; contact_name: string; email: string; needs_approval: boolean; lead_score: number | null };
type Found = { available: number; already_emailed: number; items: Candidate[]; sent_today: number; daily_limit: number };
type Meta = { categories: string[]; products: string[]; arn_statuses: string[]; priorities: string[] };
type Filters = Record<string, string>;

const MAX = 200;

/** Overview: pick up to 200 distributors by city, name and so on, and email them. Anyone emailed this way
 * before is left out here, so each send reaches new distributors (the Prospect Database can still email
 * them one by one). */
export function BulkEmailCard() {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [cities, setCities] = useState<{ id: number; name: string }[]>([]);
  const [states, setStates] = useState<{ state: string; count: number }[]>([]);
  const [filters, setFilters] = useState<Filters>({});
  const [howMany, setHowMany] = useState(String(MAX));
  const [found, setFound] = useState<Found | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [emailTo, setEmailTo] = useState<number[] | null>(null);

  useEffect(() => {
    api<Meta>("/prospects/meta").then(setMeta).catch(() => {});
    api<{ id: number; name: string }[]>("/cities").then(setCities).catch(() => {});
    api<{ state: string; count: number }[]>("/prospects/states").then(setStates).catch(() => {});
  }, []);

  const set = (k: string, v: string) => setFilters((f) => ({ ...f, [k]: v }));

  async function find() {
    const limit = Math.max(1, Math.min(MAX, Number(howMany) || MAX));
    setHowMany(String(limit));
    setBusy(true);
    try {
      const body: Record<string, string | number> = { limit };
      for (const [k, v] of Object.entries(filters)) if (v) body[k] = ["city_id", "min_score"].includes(k) ? Number(v) : v;
      const r = await api<Found>("/comm/direct-email/candidates", { method: "POST", json: body });
      setFound(r);
      setPicked(new Set(r.items.map((x) => x.id)));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const left = found ? Math.max(0, found.daily_limit - found.sent_today) : MAX;
  const ids = useMemo(() => (found?.items ?? []).filter((x) => picked.has(x.id)).map((x) => x.id), [found, picked]);
  const toggle = (id: number) => setPicked((p) => {
    const n = new Set(p);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });

  return (
    <Card className="mb-4">
      <CardHeader>
        <CardTitle>Email distributors</CardTitle>
        <CardDescription>
          Pick up to {MAX} distributors by city, name and more, then choose an email template. Only distributors with an email address who
          haven&apos;t been emailed before are listed, so every send reaches new ones. To email someone again, use ✉ in the Prospect Database.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="grid gap-1">
            <Label htmlFor="be-q" className="text-xs">Name, ARN or email</Label>
            <Input id="be-q" className="w-56" placeholder="e.g. wealth, capital" value={filters.q ?? ""} onChange={(e) => set("q", e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && find()} />
          </div>
          <NativeSelect value={filters.city_id} onChange={(v) => set("city_id", v)} placeholder="All cities"
            options={[...cities.map((c) => ({ value: c.id, label: c.name })), { value: 0, label: "Rest of India" }]} />
          <NativeSelect value={filters.state} onChange={(v) => set("state", v)} placeholder="All states"
            options={states.map((x) => ({ value: x.state, label: `${x.state} (${x.count.toLocaleString("en-IN")})` }))} />
          <NativeSelect value={filters.category} onChange={(v) => set("category", v)} placeholder="All categories" options={meta?.categories ?? []} />
          <NativeSelect value={filters.product} onChange={(v) => set("product", v)} placeholder="All products" options={meta?.products ?? []} />
          <NativeSelect value={filters.priority} onChange={(v) => set("priority", v)} placeholder="Priority: any" options={meta?.priorities ?? []} />
          <NativeSelect value={filters.arn_status} onChange={(v) => set("arn_status", v)} placeholder="ARN: any" options={meta?.arn_statuses ?? []} />
          <div className="grid gap-1">
            <Label htmlFor="be-n" className="text-xs">How many</Label>
            <Input id="be-n" type="number" min={1} max={MAX} className="w-24" value={howMany} onChange={(e) => setHowMany(e.target.value)} />
          </div>
          <Button disabled={busy} onClick={find}><Search /> {busy ? "Finding…" : "Find distributors"}</Button>
          {Object.values(filters).some(Boolean) && <Button variant="ghost" size="sm" onClick={() => setFilters({})}>Clear filters</Button>}
        </div>

        {found && (
          <>
            <p className="text-sm">
              <b>{found.available.toLocaleString("en-IN")}</b> match and haven&apos;t been emailed yet
              {found.already_emailed > 0 && <span className="text-muted-foreground"> · {found.already_emailed.toLocaleString("en-IN")} already emailed (left out)</span>}
              {found.items.length > 0 && <> · showing the top {found.items.length} by lead score</>}.
              <span className="text-muted-foreground"> Emails left today: {left} of {found.daily_limit}.</span>
            </p>
            {found.items.length > 0 ? (
              <div className="max-h-80 overflow-y-auto rounded-md border">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-muted text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="w-8 px-2 py-1.5">
                        <Checkbox aria-label="Select all" checked={picked.size === found.items.length}
                          onCheckedChange={(v) => setPicked(v ? new Set(found.items.map((x) => x.id)) : new Set())} />
                      </th>
                      <th className="px-2 py-1.5">Distributor</th><th className="px-2 py-1.5">Contact</th>
                      <th className="px-2 py-1.5">City</th><th className="px-2 py-1.5">Email</th>
                    </tr>
                  </thead>
                  <tbody>
                    {found.items.map((x) => (
                      <tr key={x.id} className="border-t hover:bg-muted/50">
                        <td className="px-2 py-1"><Checkbox aria-label={`Select ${x.name}`} checked={picked.has(x.id)} onCheckedChange={() => toggle(x.id)} /></td>
                        <td className="px-2 py-1">{x.name}{x.needs_approval && <span className="ml-1 text-xs text-status-warning">(not yet approved)</span>}</td>
                        <td className="px-2 py-1">{x.contact_name !== x.name ? x.contact_name : <span className="text-muted-foreground">—</span>}</td>
                        <td className="px-2 py-1">{x.city ?? "—"}</td>
                        <td className="px-2 py-1 text-muted-foreground">{x.email}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No one left to email for these filters.</p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button disabled={!ids.length} onClick={() => setEmailTo(ids)}><Mail /> Email {ids.length} selected</Button>
              {ids.length > left && <span className="text-sm text-status-warning">Only {left} more can go out today; the rest are skipped.</span>}
            </div>
          </>
        )}
      </CardContent>
      <DirectEmailDialog open={!!emailTo} orgIds={emailTo ?? []} onClose={() => { setEmailTo(null); find(); }} />
    </Card>
  );
}
