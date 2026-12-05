"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Empty, ExternalLink, NativeSelect, StatusBadge, fmtDate } from "@/components/app/bits";
import { hasRole, useCurrentUser } from "@/components/app/shell";
import { LinkedInPeople, type LinkedInBlock } from "@/components/app/linkedin";
import { api } from "@/lib/api";
import type { Meta, ProspectRow, UserRow } from "@/lib/types";

type Detail = {
  prospect: ProspectRow;
  business_model: string | null;
  activity_status: string;
  relevance: string | null;
  relevance_reason: string | null;
  classification_method: string | null;
  outreach_basis: string;
  review_reasons: string[];
  review_notes: string | null;
  suppression_reasons: string[];
  locations: { id: number; address: string | null; city: string | null; pincode: string | null; maps_url: string | null; business_status: string | null; places_content_expires_at: string | null }[];
  contacts: { id: number; type: string; value: string; person_name: string | null; designation: string | null; status: string; detail: Record<string, unknown>; is_public: boolean; data_subject: string; source: string | null; source_url: string | null; verified_at: string | null; expires_at: string | null }[];
  registrations: { id: number; arn: string; registered_name: string; status: string; holder_type: string; valid_from: string | null; valid_till: string | null; city: string | null; euin: string | null; verification_source: string | null; evidence: string | null; last_verified_at: string | null }[];
  products: { product: string; confidence: number; evidence: string | null; source_url: string | null; method: string }[];
  score: { total: number; override_score: number | null; override_reason: string | null; computed_at: string; rationale: { component: string; score: number; max: number; details: string[] }[] } | null;
  evidence: { id: number; source: string; field: string; value: string | null; excerpt: string | null; url: string | null; captured_at: string; expires_at: string | null }[];
  verification_history: { kind: string; entity_type: string; status: string; previous: string | null; method: string; evidence: string | null; source_url: string | null; at: string }[];
  activities: { id: number; type: string; from: string | null; to: string | null; note: string | null; follow_up_at: string | null; user: string | null; at: string }[];
  linkedin: LinkedInBlock;
};

export default function ProspectDetailPage() {
  const { id } = useParams<{ id: string }>();
  const user = useCurrentUser();
  const [d, setD] = useState<Detail | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [users, setUsers] = useState<UserRow[]>([]);

  const load = useCallback(() => {
    api<Detail>(`/prospects/${id}`).then(setD).catch((e) => toast.error(e.message));
  }, [id]);
  useEffect(() => {
    load();
    api<Meta>("/prospects/meta").then(setMeta);
    api<UserRow[]>("/users").then(setUsers);
  }, [load]);

  async function act(path: string, body: unknown, ok: string, method: "POST" | "PATCH" = "POST") {
    try {
      await api(path, { method, json: body });
      toast.success(ok);
      load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  const patch = (body: unknown, ok = "Saved") => act(`/prospects/${id}`, body, ok, "PATCH");

  if (!d) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const p = d.prospect;
  const canReview = hasRole(user, "compliance", "manager");
  const canEdit = hasRole(user, "manager") || (user?.role === "rm" && p.assigned_rm_id === user.id);

  return (
    <>
      <Link href="/prospects" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> Prospect Database
      </Link>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="font-mono text-xs text-muted-foreground">{p.prospect_code}</div>
          <h1 className="text-2xl font-normal">{p.name}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <span>{p.city ?? "No metro"}</span>·<span>{p.category ?? "Unclassified"}</span>·<ExternalLink href={p.website} />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Badge label="ARN" status={p.arn_status} />
          <Badge label="Identity" status={p.identity_status} />
          <Badge label="Contact" status={p.contact_status} />
          <Badge label="Review" status={p.review_status} />
          <div className="rounded-lg border px-3 py-1.5 text-center">
            <div className="text-[11px] text-muted-foreground">Lead score</div>
            <div className="text-lg font-semibold tabular-nums">{p.lead_score ?? "—"}</div>
          </div>
        </div>
      </div>

      {d.suppression_reasons.length > 0 && (
        <div className="mb-4 rounded-lg border border-status-critical/40 bg-status-critical/10 p-3 text-sm">
          <strong>Do not contact.</strong> {d.suppression_reasons.join(" · ")}
        </div>
      )}
      {d.review_reasons.length > 0 && (
        <div className="mb-4 rounded-lg border border-status-warning/40 bg-status-warning/10 p-3 text-sm">
          <strong>Needs review:</strong> {d.review_reasons.join(" · ")}
        </div>
      )}

      <Tabs defaultValue="overview">
        <TabsList className="mb-3 flex-wrap">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="people">People ({d.linkedin.people.length})</TabsTrigger>
          <TabsTrigger value="verification">Verification</TabsTrigger>
          <TabsTrigger value="score">Score</TabsTrigger>
          <TabsTrigger value="evidence">Source evidence ({d.evidence.length})</TabsTrigger>
          <TabsTrigger value="pipeline">Pipeline ({d.activities.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle>Business profile</CardTitle>
                <CardDescription>Classification method: {d.classification_method ?? "not yet classified"}</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3 text-sm sm:grid-cols-2">
                <Field label="Categories">{p.categories.join(", ") || "—"}</Field>
                <Field label="Business model">{d.business_model ?? "—"}</Field>
                <Field label="Activity">{d.activity_status}</Field>
                <Field label="Relevance for Niveshaay">{d.relevance ?? "—"}{d.relevance_reason && <div className="text-xs text-muted-foreground">{d.relevance_reason}</div>}</Field>
                <Field label="Outreach legal basis">{d.outreach_basis}</Field>
                <Field label="Locations">
                  {d.locations.map((l) => (
                    <div key={l.id} className="mb-1">
                      {l.address ?? <span className="text-muted-foreground">Address purged (Places cache expired)</span>}
                      {l.maps_url && <> · <ExternalLink href={l.maps_url}>Google Maps</ExternalLink></>}
                      {l.business_status && <span className="text-xs text-muted-foreground"> · {l.business_status}</span>}
                    </div>
                  ))}
                  {!d.locations.length && "—"}
                </Field>
                <div className="sm:col-span-2">
                  <div className="mb-1 text-xs font-medium text-muted-foreground">Products (with evidence)</div>
                  {d.products.length ? (
                    <ul className="space-y-1.5">
                      {d.products.map((x) => (
                        <li key={x.product}>
                          <span className="font-medium">{x.product}</span> <span className="text-xs text-muted-foreground">({x.method})</span>
                          {x.evidence && <div className="text-xs text-muted-foreground">“{x.evidence}” {x.source_url && <ExternalLink href={x.source_url}>source</ExternalLink>}</div>}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <span className="text-muted-foreground">No product evidence yet</span>
                  )}
                </div>
              </CardContent>
            </Card>
            {canEdit && <EditCard p={p} meta={meta} users={users} onSave={patch} isManager={hasRole(user, "manager")} />}
          </div>
        </TabsContent>

        <TabsContent value="people">
          <LinkedInPeople orgId={id} data={d.linkedin} canRun={hasRole(user, "manager")} canDelete={hasRole(user, "manager", "compliance")} onChanged={load} />
        </TabsContent>

        <TabsContent value="verification">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>ARN registrations</CardTitle>
                <CardDescription>Only official AMFI data, a licensed feed or a reviewer&apos;s recorded check can verify an ARN.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                {d.registrations.map((r) => (
                  <div key={r.id} className="rounded-lg border p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-medium">{r.arn}</span>
                      <StatusBadge status={r.status} />
                    </div>
                    <div className="mt-1">{r.registered_name} <span className="text-xs text-muted-foreground">({r.holder_type})</span></div>
                    <div className="text-xs text-muted-foreground">Valid {r.valid_from ?? "?"} → {r.valid_till ?? "?"} · EUIN {r.euin || "—"} · {r.city ?? ""}</div>
                    <div className="mt-1 text-xs text-muted-foreground">Source: {r.verification_source} · checked {fmtDate(r.last_verified_at, true)}</div>
                  </div>
                ))}
                {!d.registrations.length && <Empty>No official registration linked.</Empty>}
                {canReview && <ArnVerifyForm meta={meta} onSubmit={(b) => act(`/verification/${id}/arn`, b, "ARN verification recorded")} />}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Business contacts</CardTitle>
                <CardDescription>Format checks never count as verification. &quot;Publicly listed&quot; needs a source page; &quot;manually confirmed&quot; needs a recorded check.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                {d.contacts.map((c) => (
                  <div key={c.id} className="rounded-lg border p-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-xs uppercase text-muted-foreground">{c.type}</span>{" "}
                        <span className="font-medium">{c.type === "person" ? c.person_name : c.value}</span>
                        {c.designation && <span className="text-muted-foreground"> · {c.designation}</span>}
                      </div>
                      <StatusBadge status={c.status} />
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      {c.source} · <ExternalLink href={c.source_url}>source</ExternalLink>
                      {c.data_subject !== "business" && " · individual ARN holder"}
                      {c.expires_at && ` · Places cache expires ${fmtDate(c.expires_at)}`}
                      {c.detail?.mx_found === false && " · no MX record"}
                    </div>
                    {canReview && c.type !== "person" && (
                      <div className="mt-2 flex gap-1.5">
                        <Button size="xs" variant="outline" onClick={() => {
                          const ev = prompt("How was this confirmed? (e.g. 'Called, spoke to office manager on 27 Oct')");
                          if (ev) act(`/contacts/${c.id}/verify`, { status: "Manually Confirmed", evidence: ev }, "Marked confirmed");
                        }}>Confirm</Button>
                        <Button size="xs" variant="outline" onClick={() => {
                          const ev = prompt("Why is it invalid?");
                          if (ev) act(`/contacts/${c.id}/verify`, { status: "Invalid", evidence: ev }, "Marked invalid");
                        }}>Invalid</Button>
                        <Button size="xs" variant="ghost" onClick={() => act(`/contacts/${c.id}/auto-verify`, undefined, "Re-checked")}>Re-check</Button>
                      </div>
                    )}
                  </div>
                ))}
                {!d.contacts.length && <Empty>No contacts recorded.</Empty>}
                {hasRole(user, "manager", "rm", "compliance") && <AddContact onAdd={(b) => act(`/prospects/${id}/contacts`, b, "Contact added")} />}
              </CardContent>
            </Card>
            {canReview && (
              <Card className="lg:col-span-2">
                <CardHeader>
                  <CardTitle>Review decision</CardTitle>
                  <CardDescription>Approval is required before outreach statuses can be set.</CardDescription>
                </CardHeader>
                <CardContent>
                  <ReviewBox onAct={(action, notes) => act(`/verification/${id}/review`, { action, notes }, `Review: ${action}`)} />
                </CardContent>
              </Card>
            )}
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle>Verification history</CardTitle>
              </CardHeader>
              <CardContent>
                <SimpleTable
                  head={["When", "Kind", "Status", "Previous", "Method", "Evidence"]}
                  rows={d.verification_history.map((h) => [fmtDate(h.at, true), `${h.kind} (${h.entity_type})`, <StatusBadge key="s" status={h.status} />, h.previous ?? "—", h.method, h.evidence ?? "—"])}
                />
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="score">
          <Card>
            <CardHeader>
              <CardTitle>Score rationale</CardTitle>
              <CardDescription>
                Computed {d.score ? fmtDate(d.score.computed_at, true) : "—"} · calculated total {d.score?.total ?? "—"}
                {d.score?.override_score != null && ` · overridden to ${d.score.override_score}: ${d.score.override_reason}`}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {d.score?.rationale.map((c) => (
                <div key={c.component}>
                  <div className="flex justify-between text-sm font-medium">
                    <span>{c.component}</span>
                    <span className="tabular-nums">{c.score} / {c.max}</span>
                  </div>
                  <div className="my-1 h-1.5 overflow-hidden rounded-full bg-muted">
                    <div className="h-full rounded-full bg-chart-1" style={{ width: `${(100 * c.score) / c.max}%` }} />
                  </div>
                  <ul className="text-xs text-muted-foreground">{c.details.map((x) => <li key={x}>{x}</li>)}</ul>
                </div>
              ))}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => act(`/prospects/${id}/rescore`, undefined, "Rescored")}>Recalculate</Button>
                {hasRole(user, "manager") && <OverrideForm onSubmit={(score, reason) => act(`/prospects/${id}/score-override`, { score, reason }, "Score updated")} />}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="evidence">
          <Card>
            <CardHeader>
              <CardTitle>Field-level source evidence</CardTitle>
              <CardDescription>Every stored value and where it came from. Google Places values carry an expiry and are purged unless corroborated.</CardDescription>
            </CardHeader>
            <CardContent>
              <SimpleTable
                head={["Captured", "Field", "Value", "Source", "URL", "Excerpt", "Expires"]}
                rows={d.evidence.map((e) => [fmtDate(e.captured_at, true), e.field, e.value ?? "—", e.source, <ExternalLink key="u" href={e.url}>open</ExternalLink>, <span key="x" className="text-xs text-muted-foreground">{e.excerpt ?? ""}</span>, e.expires_at ? fmtDate(e.expires_at) : "—"])}
              />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="pipeline">
          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle>Activity log</CardTitle>
                <CardDescription>Status {p.pipeline_status} · last contacted {fmtDate(p.last_contacted_at)} · next follow-up {fmtDate(p.next_follow_up_at)}</CardDescription>
              </CardHeader>
              <CardContent>
                <SimpleTable
                  head={["When", "Who", "Type", "Status change", "Note", "Follow-up"]}
                  rows={d.activities.map((a) => [fmtDate(a.at, true), a.user ?? "system", a.type, a.to ? `${a.from ?? "—"} → ${a.to}` : "—", a.note ?? "—", fmtDate(a.follow_up_at)])}
                />
              </CardContent>
            </Card>
            {(hasRole(user, "manager") || (user?.role === "rm" && p.assigned_rm_id === user.id)) && (
              <Card>
                <CardHeader>
                  <CardTitle>Log activity</CardTitle>
                </CardHeader>
                <CardContent>
                  <ActivityForm meta={meta} onSubmit={(b) => act(`/prospects/${id}/activities`, b, "Activity logged")} />
                </CardContent>
              </Card>
            )}
          </div>
        </TabsContent>
      </Tabs>
    </>
  );
}

function Badge({ label, status }: { label: string; status: string }) {
  return (
    <div className="rounded-lg border px-2.5 py-1.5">
      <div className="mb-0.5 text-[11px] text-muted-foreground">{label}</div>
      <StatusBadge status={status} />
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-0.5 text-xs font-medium text-muted-foreground">{label}</div>
      <div>{children}</div>
    </div>
  );
}

function SimpleTable({ head, rows }: { head: string[]; rows: React.ReactNode[][] }) {
  if (!rows.length) return <Empty>Nothing recorded yet.</Empty>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr>{head.map((h) => <th key={h} className="px-2 py-1.5 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t align-top">
              {r.map((c, j) => <td key={j} className="max-w-md px-2 py-1.5 break-words">{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EditCard({ p, meta, users, onSave, isManager }: { p: ProspectRow; meta: Meta | null; users: UserRow[]; onSave: (b: unknown) => void; isManager: boolean }) {
  const [remarks, setRemarks] = useState(p.remarks ?? "");
  const [follow, setFollow] = useState(p.next_follow_up_at?.slice(0, 10) ?? "");
  return (
    <Card>
      <CardHeader>
        <CardTitle>Manage</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {isManager && (
          <>
            <Label>Assigned RM</Label>
            <NativeSelect className="w-full" value={p.assigned_rm_id ?? ""} placeholder="Unassigned"
              onChange={(v) => onSave({ assigned_rm_id: v ? Number(v) : null })}
              options={users.filter((u) => u.is_active).map((u) => ({ value: u.id, label: `${u.full_name} (${u.role})` }))} />
            <Label>Primary category</Label>
            <NativeSelect className="w-full" value={p.category ?? ""} placeholder="—" onChange={(v) => v && onSave({ category: v })} options={meta?.categories ?? []} />
            <Label>Products (manual set)</Label>
            <div className="flex flex-wrap gap-1.5">
              {meta?.products.map((prod) => {
                const on = p.products.includes(prod);
                return (
                  <button key={prod} type="button" onClick={() => onSave({ products: on ? p.products.filter((x) => x !== prod) : [...p.products, prod] })}
                    className={`rounded-md border px-2 py-0.5 text-xs ${on ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground"}`}>
                    {prod}
                  </button>
                );
              })}
            </div>
          </>
        )}
        <Label>Outreach status</Label>
        <NativeSelect className="w-full" value={p.pipeline_status} onChange={(v) => onSave({ pipeline_status: v })} options={meta?.pipeline_statuses ?? []} />
        <Label htmlFor="follow">Next follow-up</Label>
        <div className="flex gap-2">
          <Input id="follow" type="date" value={follow} onChange={(e) => setFollow(e.target.value)} />
          <Button size="sm" variant="outline" onClick={() => onSave({ next_follow_up_at: follow ? `${follow}T09:00:00` : null })}>Set</Button>
        </div>
        <Label htmlFor="remarks">Remarks</Label>
        <Textarea id="remarks" value={remarks} onChange={(e) => setRemarks(e.target.value)} />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => onSave({ remarks })}>Save remarks</Button>
          {isManager && (
            <Button size="sm" variant="outline" onClick={() =>
              api<{ zoho_id: string }>(`/prospects/${p.id}/push-zoho`, { method: "POST" })
                .then((r) => toast.success(`Pushed to Zoho CRM (${r.zoho_id})`))
                .catch((e) => toast.error(e.message))}>
              Push to Zoho
            </Button>
          )}
          {!p.do_not_contact && (
            <Button size="sm" variant="destructive" onClick={() => confirm("Mark as Do Not Contact? This adds a suppression record.") && onSave({ do_not_contact: true })}>
              Do not contact
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function ArnVerifyForm({ meta, onSubmit }: { meta: Meta | null; onSubmit: (b: unknown) => void }) {
  const [f, setF] = useState({ arn: "", status: "Verified Active", evidence: "", source_url: "https://www.amfiindia.com/locate-distributor", registered_name: "", valid_till: "" });
  return (
    <form
      className="space-y-2 rounded-lg border border-dashed p-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ ...f, arn: f.arn || null, registered_name: f.registered_name || null, valid_till: f.valid_till || null });
      }}
    >
      <div className="text-xs font-medium">Record a manual ARN check</div>
      <div className="grid gap-2 sm:grid-cols-2">
        <Input placeholder="ARN (e.g. ARN-12345)" value={f.arn} onChange={(e) => setF({ ...f, arn: e.target.value })} />
        <NativeSelect value={f.status} onChange={(v) => setF({ ...f, status: v })} options={(meta?.arn_statuses ?? []).filter((s) => s !== "Pending Verification")} />
        <Input placeholder="Registered name (as on AMFI)" value={f.registered_name} onChange={(e) => setF({ ...f, registered_name: e.target.value })} />
        <Input type="date" aria-label="Valid till" value={f.valid_till} onChange={(e) => setF({ ...f, valid_till: e.target.value })} />
      </div>
      <Input placeholder="Source URL" value={f.source_url} onChange={(e) => setF({ ...f, source_url: e.target.value })} />
      <Textarea required placeholder="Evidence: what you saw, e.g. 'AMFI search on 27-Oct-2026 shows ARN valid till 31-Mar-2028'" value={f.evidence} onChange={(e) => setF({ ...f, evidence: e.target.value })} />
      <Button size="sm" type="submit">Record verification</Button>
    </form>
  );
}

function AddContact({ onAdd }: { onAdd: (b: unknown) => void }) {
  const [f, setF] = useState({ contact_type: "email", value: "", person_name: "", designation: "", source_url: "" });
  return (
    <form className="grid gap-2 rounded-lg border border-dashed p-3 sm:grid-cols-2" onSubmit={(e) => {
      e.preventDefault();
      onAdd({ ...f, person_name: f.person_name || null, designation: f.designation || null, source_url: f.source_url || null });
      setF({ ...f, value: "", person_name: "", designation: "" });
    }}>
      <div className="text-xs font-medium sm:col-span-2">Add business contact</div>
      <NativeSelect value={f.contact_type} onChange={(v) => setF({ ...f, contact_type: v })} options={["email", "phone", "person"]} />
      <Input required placeholder={f.contact_type === "person" ? "Name" : "Value"} value={f.value} onChange={(e) => setF({ ...f, value: e.target.value, person_name: f.contact_type === "person" ? e.target.value : f.person_name })} />
      {f.contact_type === "person" && <Input placeholder="Designation" value={f.designation} onChange={(e) => setF({ ...f, designation: e.target.value })} />}
      <Input placeholder="Source URL (where it is published)" value={f.source_url} onChange={(e) => setF({ ...f, source_url: e.target.value })} />
      <Button size="sm" type="submit" className="sm:col-span-2">Add</Button>
    </form>
  );
}

function ReviewBox({ onAct }: { onAct: (action: string, notes: string) => void }) {
  const [notes, setNotes] = useState("");
  return (
    <div className="space-y-2">
      <Textarea placeholder="Review notes (what you checked)" value={notes} onChange={(e) => setNotes(e.target.value)} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => onAct("approve", notes)}>Approve</Button>
        <Button size="sm" variant="outline" onClick={() => onAct("flag", notes)}>Flag</Button>
        <Button size="sm" variant="destructive" onClick={() => onAct("reject", notes)}>Reject</Button>
        <Button size="sm" variant="ghost" onClick={() => onAct("reopen", notes)}>Reopen</Button>
      </div>
    </div>
  );
}

function OverrideForm({ onSubmit }: { onSubmit: (score: number | null, reason: string) => void }) {
  const [score, setScore] = useState("");
  const [reason, setReason] = useState("");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input className="w-20" type="number" min={0} max={100} placeholder="0–100" value={score} onChange={(e) => setScore(e.target.value)} />
      <Input className="w-64" placeholder="Reason for override" value={reason} onChange={(e) => setReason(e.target.value)} />
      <Button size="sm" variant="outline" onClick={() => onSubmit(score ? Number(score) : null, reason)}>
        {score ? "Override" : "Clear override"}
      </Button>
    </div>
  );
}

function ActivityForm({ meta, onSubmit }: { meta: Meta | null; onSubmit: (b: unknown) => void }) {
  const [f, setF] = useState({ activity_type: "note", note: "", to_status: "", follow_up_at: "" });
  return (
    <form className="space-y-2" onSubmit={(e) => {
      e.preventDefault();
      onSubmit({ activity_type: f.activity_type, note: f.note || null, to_status: f.to_status || null, follow_up_at: f.follow_up_at ? `${f.follow_up_at}T09:00:00` : null });
      setF({ activity_type: "note", note: "", to_status: "", follow_up_at: "" });
    }}>
      <NativeSelect className="w-full" value={f.activity_type} onChange={(v) => setF({ ...f, activity_type: v })} options={["note", "call", "email", "meeting", "follow_up"]} />
      <NativeSelect className="w-full" value={f.to_status} onChange={(v) => setF({ ...f, to_status: v })} placeholder="Keep current status" options={meta?.pipeline_statuses ?? []} />
      <Textarea placeholder="Note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
      <Label htmlFor="fu">Follow-up date</Label>
      <Input id="fu" type="date" value={f.follow_up_at} onChange={(e) => setF({ ...f, follow_up_at: e.target.value })} />
      <Button size="sm" type="submit">Log</Button>
    </form>
  );
}
