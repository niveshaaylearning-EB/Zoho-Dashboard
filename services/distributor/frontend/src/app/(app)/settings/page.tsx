"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Empty, ExternalLink, NativeSelect, PageHeader, StatusBadge, fmtDate } from "@/components/app/bits";
import { hasRole, useCurrentUser } from "@/components/app/shell";
import { AccessRequests } from "@/components/app/access-requests";
import { EMBEDDED } from "@/lib/api";
import { api } from "@/lib/api";
import type { City, Meta, UserRow } from "@/lib/types";

export default function SettingsPage() {
  const user = useCurrentUser();
  return (
    <>
      <PageHeader title="Settings & Compliance" description="Metro targets, users and roles, data-source terms, outreach approval, retention, do-not-contact list and the audit trail." />
      <Tabs defaultValue="cities">
        <TabsList className="mb-3 flex-wrap">
          <TabsTrigger value="cities">Cities & targets</TabsTrigger>
          <TabsTrigger value="users">Users</TabsTrigger>
          <TabsTrigger value="sources">Data sources</TabsTrigger>
          <TabsTrigger value="compliance">Compliance</TabsTrigger>
          <TabsTrigger value="suppression">Do-not-contact</TabsTrigger>
          {hasRole(user, "compliance") && <TabsTrigger value="audit">Audit log</TabsTrigger>}
        </TabsList>
        <TabsContent value="cities"><Cities canEdit={hasRole(user, "manager")} /></TabsContent>
        <TabsContent value="users" className="space-y-4">
          {/* Embedded: who may open the Distributor is decided on the Niveshaay app's Access requests page. */}
          {user?.role === "admin" && !EMBEDDED && <AccessRequests />}
          <Users canEdit={user?.role === "admin"} />
        </TabsContent>
        <TabsContent value="sources"><Sources canEdit={user?.role === "admin"} /></TabsContent>
        <TabsContent value="compliance"><Compliance /></TabsContent>
        <TabsContent value="suppression"><Suppression /></TabsContent>
        {hasRole(user, "compliance") && <TabsContent value="audit"><Audit /></TabsContent>}
      </Tabs>
    </>
  );
}

function Cities({ canEdit }: { canEdit: boolean }) {
  const [cities, setCities] = useState<City[]>([]);
  const [draft, setDraft] = useState<Record<number, City>>({});
  const [newCity, setNewCity] = useState({ name: "", state: "", target_leads: "100", aliases: "" });
  const load = useCallback(() => api<City[]>("/cities").then((c) => { setCities(c); setDraft({}); }), []);
  useEffect(() => { load(); }, [load]);

  async function save(c: City) {
    try {
      await api(`/cities/${c.id}`, { method: "PUT", json: { name: c.name, state: c.state, target_leads: Number(c.target_leads), aliases: c.aliases, is_active: c.is_active, sort_order: c.sort_order } });
      toast.success(`${c.name} saved`);
      load();
    } catch (e) { toast.error((e as Error).message); }
  }
  async function add() {
    try {
      await api("/cities", { method: "POST", json: { name: newCity.name, state: newCity.state, target_leads: Number(newCity.target_leads), aliases: newCity.aliases.split(",").map((s) => s.trim()).filter(Boolean), sort_order: cities.length } });
      setNewCity({ name: "", state: "", target_leads: "100", aliases: "" });
      toast.success("City added");
      load();
    } catch (e) { toast.error((e as Error).message); }
  }
  const total = cities.filter((c) => c.is_active).reduce((s, c) => s + Number(draft[c.id]?.target_leads ?? c.target_leads), 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Metro targets (total {total.toLocaleString("en-IN")})</CardTitle>
        <CardDescription>Aliases are the suburbs and business districts matched to each metro during discovery and import.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {cities.map((c) => {
          const d = draft[c.id] ?? c;
          const set = (patch: Partial<City>) => setDraft({ ...draft, [c.id]: { ...d, ...patch } });
          return (
            <div key={c.id} className="grid gap-2 rounded-lg border p-3 text-sm md:grid-cols-[200px_110px_1fr_auto] md:items-center">
              <div>
                <div className="font-medium">{c.name}</div>
                <div className="text-xs text-muted-foreground">{c.state} · {c.prospect_count} found</div>
              </div>
              <Input type="number" min={0} disabled={!canEdit} value={d.target_leads} onChange={(e) => set({ target_leads: Number(e.target.value) })} aria-label={`${c.name} target`} />
              <Input disabled={!canEdit} value={d.aliases.join(", ")} onChange={(e) => set({ aliases: e.target.value.split(",").map((s) => s.trim()) })} aria-label={`${c.name} aliases`} />
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-1 text-xs"><Checkbox disabled={!canEdit} checked={d.is_active} onCheckedChange={(v) => set({ is_active: !!v })} /> Active</label>
                {canEdit && draft[c.id] && <Button size="sm" onClick={() => save({ ...d, aliases: d.aliases.filter(Boolean) })}>Save</Button>}
              </div>
            </div>
          );
        })}
        {canEdit && (
          <div className="grid gap-2 rounded-lg border border-dashed p-3 md:grid-cols-[1fr_1fr_110px_2fr_auto]">
            <Input placeholder="City name" value={newCity.name} onChange={(e) => setNewCity({ ...newCity, name: e.target.value })} />
            <Input placeholder="State" value={newCity.state} onChange={(e) => setNewCity({ ...newCity, state: e.target.value })} />
            <Input type="number" placeholder="Target" value={newCity.target_leads} onChange={(e) => setNewCity({ ...newCity, target_leads: e.target.value })} />
            <Input placeholder="Aliases (comma separated)" value={newCity.aliases} onChange={(e) => setNewCity({ ...newCity, aliases: e.target.value })} />
            <Button onClick={add} disabled={!newCity.name || !newCity.state}>Add city</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Users({ canEdit }: { canEdit: boolean }) {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [f, setF] = useState({ email: "", full_name: "", role: "rm" });
  const load = useCallback(() => api<UserRow[]>("/users").then(setUsers), []);
  useEffect(() => { load(); api<Meta>("/prospects/meta").then(setMeta); }, [load]);

  async function update(id: number, body: Record<string, unknown>) {
    try { await api(`/users/${id}`, { method: "PATCH", json: body }); toast.success("Saved"); load(); } catch (e) { toast.error((e as Error).message); }
  }
  async function create(e: React.FormEvent) {
    e.preventDefault();
    try { await api("/users", { method: "POST", json: f }); toast.success("User created"); setF({ email: "", full_name: "", role: "rm" }); load(); } catch (err) { toast.error((err as Error).message); }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Users and roles</CardTitle>
        <CardDescription>admin: everything · compliance: review, suppression, outreach approval, audit · manager: discovery, assignment, exports · rm: assigned prospects only · viewer: read-only</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-muted-foreground"><tr>{["Name", "Email", "WhatsApp", "Role", "Active", "Last login"].map((h) => <th key={h} className="px-2 py-1.5 font-medium">{h}</th>)}</tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className="border-t">
                <td className="px-2 py-1.5">{u.full_name}</td>
                <td className="px-2 py-1.5">{u.email}</td>
                <td className="px-2 py-1.5 whitespace-nowrap">{u.whatsapp_verified_at ? u.whatsapp_phone : <span className="text-xs text-muted-foreground">not verified</span>}</td>
                <td className="px-2 py-1.5">{canEdit ? <NativeSelect value={u.role} onChange={(v) => update(u.id, { role: v })} options={meta?.roles ?? []} /> : u.role}</td>
                <td className="px-2 py-1.5"><Checkbox disabled={!canEdit} checked={u.is_active} onCheckedChange={(v) => update(u.id, { is_active: !!v })} /></td>
                <td className="px-2 py-1.5">{fmtDate(u.last_login_at, true)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {canEdit && (
          <form onSubmit={create} className="grid gap-2 rounded-lg border border-dashed p-3 md:grid-cols-5">
            <Input required placeholder="Full name" value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} />
            <Input required type="email" placeholder="Email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
            <NativeSelect value={f.role} onChange={(v) => setF({ ...f, role: v })} options={meta?.roles ?? []} />
            <Button type="submit">Add user</Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

type Source = { key: string; name: string; kind: string; terms_url: string | null; is_enabled: boolean; requires_credentials: boolean; configured: boolean; compliance_notes: string | null };

function Sources({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<Source[]>([]);
  const load = useCallback(() => api<Source[]>("/sources").then(setRows), []);
  useEffect(() => { load(); }, [load]);
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      {rows.map((s) => (
        <Card key={s.key}>
          <CardHeader>
            <CardTitle className="flex items-center justify-between gap-2">
              <span>{s.name}</span>
              <StatusBadge status={s.configured ? "Configured" : "Not configured"} />
            </CardTitle>
            <CardDescription>{s.kind} · {s.requires_credentials ? "requires credentials" : "no credentials needed"} · <ExternalLink href={s.terms_url}>terms</ExternalLink></CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p className="text-muted-foreground">{s.compliance_notes}</p>
            <label className="flex items-center gap-1.5">
              <Checkbox disabled={!canEdit} checked={s.is_enabled} onCheckedChange={async (v) => {
                try { await api(`/sources/${s.key}?is_enabled=${!!v}`, { method: "PATCH" }); load(); } catch (e) { toast.error((e as Error).message); }
              }} /> Enabled
            </label>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function Compliance() {
  const user = useCurrentUser();
  const [outreach, setOutreach] = useState<Record<string, unknown> | null>(null);
  const [retention, setRetention] = useState<Record<string, number> | null>(null);
  const [verification, setVerification] = useState<Record<string, boolean> | null>(null);
  const load = useCallback(() => {
    api<Record<string, unknown>>("/settings/outreach").then(setOutreach);
    api<Record<string, number>>("/settings/retention").then(setRetention);
    api<Record<string, boolean>>("/settings/verification").then(setVerification);
  }, []);
  useEffect(load, [load]);
  async function put(key: string, value: unknown) {
    try { await api(`/settings/${key}`, { method: "PUT", json: value }); toast.success("Saved"); load(); } catch (e) { toast.error((e as Error).message); }
  }
  const isAdmin = user?.role === "admin";
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card>
        <CardHeader>
          <CardTitle>Bulk outreach approval</CardTitle>
          <CardDescription>The system never sends marketing communications itself. This records compliance approval before any bulk campaign is run in an external tool.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {outreach && (
            <>
              <StatusBadge status={outreach.bulk_outreach_enabled ? "Approved" : "Pending Review"} />
              {Boolean(outreach.approved_by) && <p className="text-xs text-muted-foreground">Approved by {String(outreach.approved_by)} on {fmtDate(String(outreach.approved_at), true)}</p>}
              {hasRole(user, "compliance") && (
                <Button size="sm" variant={outreach.bulk_outreach_enabled ? "destructive" : "default"}
                  onClick={() => put("outreach", { bulk_outreach_enabled: !outreach.bulk_outreach_enabled })}>
                  {outreach.bulk_outreach_enabled ? "Revoke approval" : "Approve bulk outreach"}
                </Button>
              )}
              <p className="text-xs text-muted-foreground">An ARN holder is not automatically eligible for a SEBI-regulated research-advisory referral arrangement — confirm eligibility separately.</p>
            </>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Retention policy</CardTitle>
          <CardDescription>Applied weekly by the retention job.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {retention && (["rejected_record_days", "unengaged_record_days", "job_event_days"] as const).map((k) => (
            <div key={k} className="space-y-1">
              <Label htmlFor={k}>{k.replace(/_/g, " ")}</Label>
              <Input id={k} type="number" disabled={!isAdmin} value={retention[k]} onChange={(e) => setRetention({ ...retention, [k]: Number(e.target.value) })} />
            </div>
          ))}
          {isAdmin && <Button size="sm" onClick={() => put("retention", retention)}>Save</Button>}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Verification rules</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {verification && (
            <label className="flex items-center gap-1.5">
              <Checkbox disabled={!isAdmin} checked={verification.require_review_before_outreach}
                onCheckedChange={(v) => put("verification", { require_review_before_outreach: !!v })} />
              Require Verification Queue approval before outreach
            </label>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

type Supp = { id: number; kind: string; value: string; reason: string; source: string | null; created_at: string };

function Suppression() {
  const user = useCurrentUser();
  const [rows, setRows] = useState<Supp[]>([]);
  const [f, setF] = useState({ kind: "email", value: "", reason: "" });
  const load = useCallback(() => api<Supp[]>("/suppression").then(setRows), []);
  useEffect(() => { load(); }, [load]);
  async function add(e: React.FormEvent) {
    e.preventDefault();
    try {
      const r = await api<{ affected_prospects: number }>("/suppression", { method: "POST", json: f });
      toast.success(`Added; ${r.affected_prospects} prospect(s) marked Do Not Contact`);
      setF({ ...f, value: "", reason: "" });
      load();
    } catch (err) { toast.error((err as Error).message); }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Do-not-contact / suppression list</CardTitle>
        <CardDescription>Opt-outs and objections. Matching prospects are flagged, blocked from outreach statuses and excluded from exports.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {hasRole(user, "compliance", "manager", "rm") && (
          <form onSubmit={add} className="grid gap-2 md:grid-cols-[140px_1fr_2fr_auto]">
            <NativeSelect value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={["email", "phone", "domain", "arn", "organization"]} />
            <Input required placeholder="Value" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} />
            <Input required placeholder="Reason (e.g. opt-out request received 27 Oct)" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
            <Button type="submit">Add</Button>
          </form>
        )}
        {!rows.length ? <Empty>No suppression records.</Empty> : (
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground"><tr>{["Type", "Value", "Reason", "Added", ""].map((h) => <th key={h} className="px-2 py-1.5 font-medium">{h}</th>)}</tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t">
                  <td className="px-2 py-1.5">{r.kind}</td>
                  <td className="px-2 py-1.5 font-mono text-xs">{r.value}</td>
                  <td className="px-2 py-1.5">{r.reason}</td>
                  <td className="px-2 py-1.5">{fmtDate(r.created_at, true)}</td>
                  <td className="px-2 py-1.5">
                    {hasRole(user, "compliance") && <Button size="xs" variant="ghost" onClick={async () => {
                      if (!confirm("Remove this suppression record? Flags on prospects are not lifted automatically.")) return;
                      try { await api(`/suppression/${r.id}`, { method: "DELETE" }); load(); } catch (e) { toast.error((e as Error).message); }
                    }}>Remove</Button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}

type AuditRow = { id: number; user: string | null; action: string; entity_type: string | null; entity_id: string | null; details: Record<string, unknown>; ip: string | null; created_at: string };

function Audit() {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [action, setAction] = useState("");
  useEffect(() => {
    const t = setTimeout(() => api<AuditRow[]>(`/audit?limit=300${action ? `&action=${encodeURIComponent(action)}` : ""}`).then(setRows), 250);
    return () => clearTimeout(t);
  }, [action]);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Audit log</CardTitle>
        <CardDescription>Logins, imports, edits, verification decisions, exports, settings and suppression changes.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Input className="w-64" placeholder="Filter by action prefix (e.g. export)" value={action} onChange={(e) => setAction(e.target.value)} />
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground"><tr>{["When", "User", "Action", "Entity", "Details", "IP"].map((h) => <th key={h} className="px-2 py-1.5 font-medium">{h}</th>)}</tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t align-top">
                  <td className="px-2 py-1.5 whitespace-nowrap">{fmtDate(r.created_at, true)}</td>
                  <td className="px-2 py-1.5">{r.user ?? "system"}</td>
                  <td className="px-2 py-1.5 font-mono text-xs">{r.action}</td>
                  <td className="px-2 py-1.5 text-xs">{r.entity_type} {r.entity_id}</td>
                  <td className="max-w-lg px-2 py-1.5 font-mono text-[11px] break-all text-muted-foreground">{JSON.stringify(r.details)}</td>
                  <td className="px-2 py-1.5 text-xs">{r.ip}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
