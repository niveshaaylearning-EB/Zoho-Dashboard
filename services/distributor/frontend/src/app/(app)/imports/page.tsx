"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect, PageHeader, StatusBadge, fmtDate } from "@/components/app/bits";
import { hasRole, useCurrentUser } from "@/components/app/shell";
import { api, download, qs } from "@/lib/api";

type AmfiSummary = {
  filename: string; mode: string; rows: number; column_mapping: Record<string, string>; unmapped_columns: string[];
  registrations_created: number; registrations_updated: number; status_changes: number; prospects_created: number;
  prospects_matched: number; duplicates_in_file: string[]; errors: string[]; dry_run: boolean;
};
type Reg = { id: number; arn: string; name: string; status: string; valid_till: string | null; city: string | null; organization_id: number | null; holder_type: string; last_verified_at: string | null; verification_source: string | null };

export default function ImportsPage() {
  const user = useCurrentUser();
  const canAmfi = hasRole(user, "compliance", "manager");
  const canCsv = hasRole(user, "manager", "compliance");
  return (
    <>
      <PageHeader
        title="Imports"
        description="Official AMFI data enters through an administrator-assisted upload. Other research can be imported from CSV with a source URL on every row."
      />
      <div className="grid gap-4 xl:grid-cols-2">
        {canAmfi && <AmfiImport />}
        {canCsv && <CsvImport />}
      </div>
      <Registrations />
    </>
  );
}

function AmfiImport() {
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState("directory");
  const [createProspects, setCreateProspects] = useState(true);
  const [overrides, setOverrides] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AmfiSummary | null>(null);

  async function run(dryRun: boolean) {
    if (!file) return toast.error("Choose a file first");
    if (overrides) {
      try { JSON.parse(overrides); } catch { return toast.error("Column overrides must be valid JSON"); }
    }
    const fd = new FormData();
    fd.append("file", file);
    fd.append("mode", mode);
    fd.append("create_prospects", String(createProspects));
    fd.append("dry_run", String(dryRun));
    if (overrides) fd.append("header_overrides", overrides);
    setBusy(true);
    try {
      const r = await api<AmfiSummary>("/imports/amfi", { method: "POST", body: fd });
      setResult(r);
      toast.success(dryRun ? "Preview complete" : "Import complete");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>AMFI distributor data (assisted import)</CardTitle>
        <CardDescription>The system never automates amfiindia.com. A person downloads the data; the system imports, matches and timestamps it.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <ol className="list-inside list-decimal space-y-1 text-muted-foreground">
          <li>Open <a className="text-primary underline" href="https://www.amfiindia.com/locate-distributor" target="_blank" rel="noopener noreferrer">amfiindia.com/locate-distributor</a> in your browser.</li>
          <li>Search by city (or PIN code) and use the site&apos;s own download/Excel button.</li>
          <li>Upload the file here. Run a preview first to check the column mapping.</li>
          <li>For the suspended/terminated ARN list published by AMFI, choose that mode.</li>
        </ol>
        <Input type="file" accept=".xlsx,.xls,.csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <div className="flex flex-wrap items-center gap-4">
          <NativeSelect value={mode} onChange={setMode} options={[{ value: "directory", label: "Distributor directory" }, { value: "suspended", label: "Suspended / terminated list" }]} />
          {mode === "directory" && (
            <label className="flex items-center gap-1.5"><Checkbox checked={createProspects} onCheckedChange={(v) => setCreateProspects(!!v)} /> Create/match prospects</label>
          )}
        </div>
        <div className="space-y-1">
          <Label htmlFor="ov">Column overrides (optional JSON, e.g. {`{"arn": "ARN Code"}`})</Label>
          <Textarea id="ov" rows={2} value={overrides} onChange={(e) => setOverrides(e.target.value)} />
        </div>
        <div className="flex gap-2">
          <Button variant="outline" disabled={busy} onClick={() => run(true)}>Preview</Button>
          <Button disabled={busy} onClick={() => run(false)}>{busy ? "Importing…" : "Import"}</Button>
        </div>
        {result && (
          <div className="space-y-2 rounded-lg border bg-muted/40 p-3 text-xs">
            <div className="font-medium">{result.dry_run ? "Preview" : "Imported"} · {result.filename} · {result.rows} rows</div>
            <div>Mapped columns: {Object.entries(result.column_mapping).map(([k, v]) => `${k} ← "${v}"`).join(", ") || "none"}</div>
            {result.unmapped_columns.length > 0 && <div>Unmapped (ignored): {result.unmapped_columns.join(", ")}</div>}
            {!result.dry_run && (
              <div>Registrations: {result.registrations_created} new, {result.registrations_updated} updated, {result.status_changes} status changes · Prospects: {result.prospects_created} new, {result.prospects_matched} matched</div>
            )}
            {result.duplicates_in_file.length > 0 && <div>Duplicate ARNs in file (kept first): {result.duplicates_in_file.slice(0, 20).join(", ")}</div>}
            {result.errors.length > 0 && <div className="text-status-critical">Errors: {result.errors.slice(0, 10).join(" · ")}</div>}
            <div className="text-muted-foreground">Residence telephone columns are never imported.</div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function CsvImport() {
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState("csv_import");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ rows: number; created: number; matched_existing: number; errors: string[] } | null>(null);

  async function run() {
    if (!file) return toast.error("Choose a file first");
    const fd = new FormData();
    fd.append("file", file);
    fd.append("source", source);
    setBusy(true);
    try {
      setResult(await api("/imports/prospects", { method: "POST", body: fd }));
      toast.success("Import complete");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Research import (CSV / Excel)</CardTitle>
        <CardDescription>For prospects researched by the team, including LinkedIn company pages reviewed manually. No automated LinkedIn access is used.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">Columns: name, website, phone, email, address, city, state, arn, contact_person, designation, <strong>source_url (required)</strong>. Record only business information that is publicly displayed, and the page where you saw it.</p>
        <Button variant="outline" size="sm" onClick={() => download("/imports/template", "prospect_import_template.csv")}>Download template</Button>
        <Input type="file" accept=".xlsx,.xls,.csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <NativeSelect value={source} onChange={setSource} options={[{ value: "csv_import", label: "General research" }, { value: "linkedin_manual_import", label: "LinkedIn (manual research)" }]} />
        <Button disabled={busy} onClick={run}>{busy ? "Importing…" : "Import"}</Button>
        {result && (
          <div className="rounded-lg border bg-muted/40 p-3 text-xs">
            {result.rows} rows · {result.created} new · {result.matched_existing} matched existing
            {result.errors.length > 0 && <div className="mt-1 text-status-critical">{result.errors.slice(0, 10).join(" · ")}</div>}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Registrations() {
  const [q, setQ] = useState("");
  const [unlinked, setUnlinked] = useState(false);
  const [data, setData] = useState<{ total: number; items: Reg[] } | null>(null);
  useEffect(() => {
    const t = setTimeout(() => api<{ total: number; items: Reg[] }>(`/registrations${qs({ q, unlinked, page_size: 50 })}`).then(setData), 250);
    return () => clearTimeout(t);
  }, [q, unlinked]);
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>Official ARN registrations on file ({data?.total ?? 0})</CardTitle>
        <CardDescription>Registrations recorded from AMFI imports, a licensed feed or manual checks.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <Input className="w-64" placeholder="Search ARN or name" value={q} onChange={(e) => setQ(e.target.value)} />
          <label className="flex items-center gap-1.5 text-sm"><Checkbox checked={unlinked} onCheckedChange={(v) => setUnlinked(!!v)} /> Not linked to a prospect</label>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>{["ARN", "Registered name", "Type", "Status", "Valid till", "City", "Prospect", "Last verified", "Source"].map((h) => <th key={h} className="px-2 py-1.5 font-medium">{h}</th>)}</tr>
            </thead>
            <tbody>
              {data?.items.map((r) => (
                <tr key={r.id} className="border-t">
                  <td className="px-2 py-1.5 font-mono text-xs">{r.arn}</td>
                  <td className="px-2 py-1.5">{r.name}</td>
                  <td className="px-2 py-1.5 text-xs">{r.holder_type}</td>
                  <td className="px-2 py-1.5"><StatusBadge status={r.status} /></td>
                  <td className="px-2 py-1.5">{r.valid_till ?? "—"}</td>
                  <td className="px-2 py-1.5">{r.city ?? "—"}</td>
                  <td className="px-2 py-1.5">{r.organization_id ? <a className="text-primary hover:underline" href={`/prospects/${r.organization_id}`}>open</a> : "—"}</td>
                  <td className="px-2 py-1.5 whitespace-nowrap">{fmtDate(r.last_verified_at, true)}</td>
                  <td className="max-w-xs px-2 py-1.5 text-xs text-muted-foreground">{r.verification_source}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
