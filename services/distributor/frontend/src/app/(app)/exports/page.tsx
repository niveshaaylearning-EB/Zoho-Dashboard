"use client";

import { useCallback, useEffect, useState } from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { NativeSelect, PageHeader, fmtDate } from "@/components/app/bits";
import { hasRole, useCurrentUser } from "@/components/app/shell";
import { api, download } from "@/lib/api";
import type { City, Meta, UserRow } from "@/lib/types";

type ExportRow = { id: number; type: string; format: string; rows: number; filters: Record<string, unknown>; file: string | null; user: string | null; created_at: string };
type DQ = { generated_at: string; metrics: { metric: string; count: number; percent: number }[]; invalid_contacts: number; places_cached_contacts_pending_expiry: number; pending_duplicate_pairs: number; official_registrations_on_file: number; registrations_unlinked: number };

export default function ExportsPage() {
  const user = useCurrentUser();
  const isRm = user?.role === "rm";
  const [types, setTypes] = useState<{ key: string; label: string }[]>([]);
  const [cities, setCities] = useState<City[]>([]);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [f, setF] = useState({ export_type: "all", file_format: "xlsx", city_id: "", category: "", rm_id: "", include_suppressed: false });
  const [history, setHistory] = useState<ExportRow[]>([]);
  const [dq, setDq] = useState<DQ | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<ExportRow[]>("/exports").then(setHistory);
    api<DQ>("/reports/data-quality").then(setDq);
  }, []);
  useEffect(() => {
    api<{ key: string; label: string }[]>("/exports/types").then(setTypes);
    api<City[]>("/cities").then(setCities);
    api<Meta>("/prospects/meta").then(setMeta);
    api<UserRow[]>("/users").then(setUsers);
    load();
  }, [load]);

  async function run() {
    setBusy(true);
    try {
      const r = await api<{ id: number; rows: number; file: string }>("/exports", {
        method: "POST",
        json: { ...f, city_id: f.city_id ? Number(f.city_id) : null, category: f.category || null, rm_id: f.rm_id ? Number(f.rm_id) : null },
      });
      toast.success(`Export ready: ${r.rows} rows`);
      await download(`/exports/${r.id}/download`, r.file);
      load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Exports & Reports" description="Every export includes source attribution and verification timestamps, a Source Evidence sheet (Excel), and is logged in the audit trail. Do-not-contact records are excluded unless compliance includes them." />
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>New export</CardTitle>
            {isRm && <CardDescription>As an RM you can export the prospects assigned to you.</CardDescription>}
          </CardHeader>
          <CardContent className="grid gap-3 text-sm sm:grid-cols-2">
            {!isRm && (
              <div className="space-y-1">
                <Label>Export</Label>
                <NativeSelect className="w-full" value={f.export_type} onChange={(v) => setF({ ...f, export_type: v })} options={types.map((t) => ({ value: t.key, label: t.label }))} />
              </div>
            )}
            <div className="space-y-1">
              <Label>Format</Label>
              <NativeSelect className="w-full" value={f.file_format} onChange={(v) => setF({ ...f, file_format: v })} options={[{ value: "xlsx", label: "Excel (.xlsx)" }, { value: "csv", label: "CSV" }]} />
            </div>
            <div className="space-y-1">
              <Label>City</Label>
              <NativeSelect className="w-full" value={f.city_id} onChange={(v) => setF({ ...f, city_id: v })} placeholder="All" options={[...cities.map((c) => ({ value: c.id, label: c.name })), { value: 0, label: "Rest of India" }]} />
            </div>
            <div className="space-y-1">
              <Label>Distributor type</Label>
              <NativeSelect className="w-full" value={f.category} onChange={(v) => setF({ ...f, category: v })} placeholder="All" options={meta?.categories ?? []} />
            </div>
            {f.export_type === "rm" && !isRm && (
              <div className="space-y-1">
                <Label>Relationship manager</Label>
                <NativeSelect className="w-full" value={f.rm_id} onChange={(v) => setF({ ...f, rm_id: v })} placeholder="Choose RM" options={users.map((u) => ({ value: u.id, label: u.full_name }))} />
              </div>
            )}
            {hasRole(user, "compliance") && (
              <label className="flex items-center gap-1.5 sm:col-span-2">
                <Checkbox checked={f.include_suppressed} onCheckedChange={(v) => setF({ ...f, include_suppressed: !!v })} /> Include do-not-contact records (compliance only)
              </label>
            )}
            <div className="sm:col-span-2">
              <Button onClick={run} disabled={busy}><Download /> {busy ? "Generating…" : "Generate & download"}</Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Data-quality report</CardTitle>
            <CardDescription>Generated {dq ? fmtDate(dq.generated_at, true) : "…"}</CardDescription>
          </CardHeader>
          <CardContent className="text-sm">
            {dq && (
              <>
                <table className="w-full">
                  <tbody>
                    {dq.metrics.map((m) => (
                      <tr key={m.metric} className="border-t first:border-t-0">
                        <td className="py-1">{m.metric}</td>
                        <td className="py-1 text-right tabular-nums">{m.count.toLocaleString("en-IN")}</td>
                        <td className="w-16 py-1 text-right text-xs tabular-nums text-muted-foreground">{m.percent}%</td>
                      </tr>
                    ))}
                    <tr className="border-t"><td className="py-1">Invalid contact values</td><td className="py-1 text-right tabular-nums">{dq.invalid_contacts}</td><td /></tr>
                    <tr className="border-t"><td className="py-1">Places-cached contacts awaiting corroboration</td><td className="py-1 text-right tabular-nums">{dq.places_cached_contacts_pending_expiry}</td><td /></tr>
                    <tr className="border-t"><td className="py-1">Pending duplicate pairs</td><td className="py-1 text-right tabular-nums">{dq.pending_duplicate_pairs}</td><td /></tr>
                    <tr className="border-t"><td className="py-1">Official ARN records on file (unlinked)</td><td className="py-1 text-right tabular-nums">{dq.official_registrations_on_file} ({dq.registrations_unlinked})</td><td /></tr>
                  </tbody>
                </table>
                {hasRole(user, "manager", "compliance") && (
                  <Button className="mt-3" size="sm" variant="outline" onClick={() => download("/reports/data-quality.xlsx", "data_quality.xlsx").catch((e) => toast.error(e.message))}>
                    <Download /> Download report (.xlsx)
                  </Button>
                )}
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader><CardTitle>Export history</CardTitle></CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>{["#", "When", "By", "Type", "Format", "Rows", "Filters", ""].map((h) => <th key={h} className="px-2 py-1.5 font-medium">{h}</th>)}</tr>
            </thead>
            <tbody>
              {history.map((e) => (
                <tr key={e.id} className="border-t">
                  <td className="px-2 py-1.5">{e.id}</td>
                  <td className="px-2 py-1.5 whitespace-nowrap">{fmtDate(e.created_at, true)}</td>
                  <td className="px-2 py-1.5">{e.user}</td>
                  <td className="px-2 py-1.5">{e.type}</td>
                  <td className="px-2 py-1.5">{e.format}</td>
                  <td className="px-2 py-1.5 tabular-nums">{e.rows}</td>
                  <td className="px-2 py-1.5 text-xs text-muted-foreground">{Object.entries(e.filters).filter(([, v]) => v !== null && v !== false && v !== "").map(([k, v]) => `${k}=${v}`).join(", ")}</td>
                  <td className="px-2 py-1.5"><Button size="xs" variant="outline" onClick={() => download(`/exports/${e.id}/download`, e.file ?? "export").catch((err) => toast.error(err.message))}>Download</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </>
  );
}
