"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, CalendarClock, ExternalLink as OpenIcon, Mail, MoreHorizontal, NotebookPen, Phone, Plus, RefreshCw, Send, UserCog, Users, Workflow } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { DirectEmailDialog } from "@/components/app/direct-email-dialog";
import { EnrollDialog } from "@/components/app/enroll-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ExternalLink, NativeSelect, PageHeader, StatusBadge, fmtDate } from "@/components/app/bits";
import { hasRole, useCurrentUser } from "@/components/app/shell";
import { api, qs } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { City, CommTrack, Meta, Page, ProspectRow, UserRow } from "@/lib/types";

// `wrap` gives long-text columns a fixed width and clamps them to two lines so they never spill into the next column.
type Col = { key: keyof ProspectRow; label: string; sort?: string; render?: (r: ProspectRow) => React.ReactNode; className?: string; wrap?: string };

const SOURCE_LABELS: Record<string, string> = {
  amfi_directory_import: "AMFI directory",
  licensed_arn_feed: "Licensed ARN feed",
  google_places: "Google Places",
  search_api: "Web search",
  company_website: "Company website",
  linkedin_manual_import: "LinkedIn (manual)",
  manual_entry: "Manual entry",
  csv_import: "Research import",
  amc_disclosure_list: "AMC disclosure list",
};
const sourceLabel = (s: string | null | undefined) => (s ? (SOURCE_LABELS[s] ?? s.replace(/_/g, " ")) : null);

// Sticky left columns: checkbox (40px) + actions (44px), then the name.
const STICKY_NAME = "sticky left-[112px] z-[1] bg-background group-hover:bg-muted shadow-[inset_-1px_0_0_var(--border)]";

const COLUMNS: Col[] = [
  { key: "name", label: "Company / Distributor", sort: "name", className: STICKY_NAME, wrap: "w-56", render: (r) => <Link className="font-medium hover:underline" href={`/prospects/${r.id}`}>{r.name}</Link> },
  { key: "prospect_code", label: "Prospect ID", sort: "prospect_code", className: "font-mono text-xs" },
  { key: "arn", label: "ARN Number", className: "font-mono text-xs" },
  { key: "arn_status", label: "ARN Status", sort: "arn_status", render: (r) => <StatusBadge status={r.arn_status} /> },
  { key: "category", label: "Distributor Category", sort: "category" },
  { key: "products", label: "Products Sold", wrap: "w-48", render: (r) => r.products.join(", ") || null },
  { key: "contact_person", label: "Contact Person", wrap: "w-40" },
  { key: "designation", label: "Designation", wrap: "w-36" },
  { key: "business_mobile", label: "Business Mobile" },
  { key: "business_email", label: "Business Email" },
  { key: "website", label: "Website", render: (r) => <ExternalLink href={r.website} /> },
  { key: "city", label: "City", sort: "city" },
  { key: "state", label: "State" },
  { key: "address", label: "Business Address", wrap: "w-72" },
  { key: "source_name", label: "Source", render: (r) => sourceLabel(r.source_name) },
  { key: "source_url", label: "Source URL", render: (r) => <ExternalLink href={r.source_url}>link</ExternalLink> },
  { key: "last_verified_at", label: "Last Verified", sort: "last_verified_at", render: (r) => fmtDate(r.last_verified_at) },
  { key: "contact_status", label: "Contact Verification", render: (r) => <StatusBadge status={r.contact_status} /> },
  { key: "lead_score", label: "Lead Score", sort: "lead_score", className: "tabular-nums text-right" },
  { key: "lead_priority", label: "Priority", render: (r) => <StatusBadge status={r.lead_priority} /> },
  { key: "assigned_rm", label: "Assigned RM" },
  { key: "pipeline_status", label: "Outreach Status", sort: "pipeline_status" },
  { key: "last_contacted_at", label: "Last Contacted", sort: "last_contacted_at", render: (r) => fmtDate(r.last_contacted_at) },
  { key: "next_follow_up_at", label: "Next Follow-up", sort: "next_follow_up_at", render: (r) => fmtDate(r.next_follow_up_at) },
  { key: "remarks", label: "Remarks", wrap: "w-60" },
];

function Cell({ col, row }: { col: Col; row: ProspectRow }) {
  const value = col.render ? col.render(row) : (row[col.key] as React.ReactNode);
  if (value === null || value === undefined || value === "") return <span className="text-muted-foreground">—</span>;
  if (!col.wrap) return <>{value}</>;
  const title = typeof value === "string" ? value : col.key === "name" ? row.name : undefined;
  return (
    <div className={cn(col.wrap, "line-clamp-2 break-words whitespace-normal")} title={title}>
      {value}
    </div>
  );
}

type QuickAction = { row: ProspectRow; kind: "meeting" | "call" | "note" | "follow_up" | "status" | "rm" };

type Filters = Record<string, string>;

export default function ProspectsPage() {
  const user = useCurrentUser();
  const [meta, setMeta] = useState<Meta | null>(null);
  const [cities, setCities] = useState<City[]>([]);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [states, setStates] = useState<{ state: string; count: number }[]>([]);
  const [filters, setFilters] = useState<Filters>({});
  const [q, setQ] = useState("");
  const [sort, setSort] = useState("-lead_score");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [data, setData] = useState<Page<ProspectRow> | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [quick, setQuick] = useState<QuickAction | null>(null);
  const [tracks, setTracks] = useState<CommTrack[]>([]);
  const [sendTo, setSendTo] = useState<{ ids: number[]; name?: string; trackId?: number } | null>(null);
  const [emailTo, setEmailTo] = useState<number[] | null>(null);

  useEffect(() => {
    api<Meta>("/prospects/meta").then(setMeta);
    api<City[]>("/cities").then(setCities);
    api<UserRow[]>("/users").then(setUsers);
    api<CommTrack[]>("/comm/tracks").then(setTracks).catch(() => setTracks([]));
    api<{ state: string; count: number }[]>("/prospects/states").then(setStates);
  }, []);

  const load = useCallback(() => {
    api<Page<ProspectRow>>(`/prospects${qs({ ...filters, q, sort, page, page_size: pageSize })}`)
      .then((d) => {
        setData(d);
        setSelected(new Set());
      })
      .catch((e) => toast.error(e.message));
  }, [filters, q, sort, page, pageSize]);

  useEffect(() => {
    const t = setTimeout(load, q ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, q]);

  const setFilter = (k: string, v: string) => {
    setPage(1);
    setFilters((f) => ({ ...f, [k]: v }));
  };
  const pages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1;
  const allSelected = !!data?.items.length && data.items.every((r) => selected.has(r.id));
  const rmOptions = useMemo(() => users.filter((u) => u.is_active).map((u) => ({ value: u.id, label: `${u.full_name} (${u.role})` })), [users]);

  return (
    <>
      <PageHeader
        title="Prospect Database"
        description="Every record links to its source evidence. Open a prospect to see field-level provenance, verification history and score rationale."
        actions={
          <>
            <Button variant="outline" size="sm" onClick={load}>
              <RefreshCw /> Refresh
            </Button>
            {hasRole(user, "manager", "rm", "compliance") && (
              <Button size="sm" onClick={() => setAddOpen(true)}>
                <Plus /> Add prospect
              </Button>
            )}
          </>
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Input placeholder="Search name, ID, ARN, domain, phone, email…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} className="w-72" />
        <NativeSelect value={filters.city_id} onChange={(v) => setFilter("city_id", v)} placeholder="All cities" options={[...cities.map((c) => ({ value: c.id, label: c.name })), { value: 0, label: "Rest of India" }]} />
        <NativeSelect value={filters.state} onChange={(v) => setFilter("state", v)} placeholder="All states" options={states.map((x) => ({ value: x.state, label: `${x.state} (${x.count.toLocaleString("en-IN")})` }))} />
        <NativeSelect value={filters.category} onChange={(v) => setFilter("category", v)} placeholder="All categories" options={meta?.categories ?? []} />
        <NativeSelect value={filters.product} onChange={(v) => setFilter("product", v)} placeholder="All products" options={meta?.products ?? []} />
        <NativeSelect value={filters.arn_status} onChange={(v) => setFilter("arn_status", v)} placeholder="ARN: any" options={meta?.arn_statuses ?? []} />
        <NativeSelect value={filters.contact_status} onChange={(v) => setFilter("contact_status", v)} placeholder="Contact: any" options={meta?.contact_statuses ?? []} />
        <NativeSelect value={filters.priority} onChange={(v) => setFilter("priority", v)} placeholder="Priority: any" options={meta?.priorities ?? []} />
        <NativeSelect value={filters.pipeline_status} onChange={(v) => setFilter("pipeline_status", v)} placeholder="Outreach: any" options={meta?.pipeline_statuses ?? []} />
        <NativeSelect value={filters.rm_id} onChange={(v) => setFilter("rm_id", v)} placeholder="RM: any" options={rmOptions} />
        <NativeSelect value={filters.source} onChange={(v) => setFilter("source", v)} placeholder="Source: any" options={(meta?.sources ?? []).map((s) => ({ value: s, label: sourceLabel(s)! }))} />
        <NativeSelect value={filters.has_email} onChange={(v) => setFilter("has_email", v)} placeholder="Email: any" options={[{ value: "true", label: "Has email" }, { value: "false", label: "No email" }]} />
        <NativeSelect value={filters.has_phone} onChange={(v) => setFilter("has_phone", v)} placeholder="Phone: any" options={[{ value: "true", label: "Has phone" }, { value: "false", label: "No phone" }]} />
        {(Object.values(filters).some(Boolean) || q) && (
          <Button variant="ghost" size="sm" onClick={() => { setFilters({}); setQ(""); setPage(1); }}>
            Clear
          </Button>
        )}
      </div>

      {selected.size > 0 && (
        <div className="mb-2 flex items-center gap-2 rounded-lg border bg-muted/50 px-3 py-2 text-sm">
          <span className="font-medium">{selected.size} selected</span>
          {hasRole(user, "manager") && (
            <Button size="sm" variant="outline" onClick={() => setBulkOpen(true)}>
              Bulk edit
            </Button>
          )}
          {hasRole(user, "manager", "rm") && (
            <Button size="sm" variant="outline" onClick={() => setEmailTo([...selected])}>
              <Mail /> Email
            </Button>
          )}
          {hasRole(user, "manager", "rm") && (
            <Button size="sm" variant="outline" onClick={() => setSendTo({ ids: [...selected] })}>
              <Send /> Send communication
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear selection
          </Button>
        </div>
      )}

      <div className="overflow-auto rounded-xl border" style={{ maxHeight: "calc(100vh - 280px)" }}>
        <table className="w-full text-sm">
          <thead className="sticky top-0 z-10 bg-muted text-left text-xs text-muted-foreground">
            <tr>
              <th className="sticky left-0 z-[2] w-10 min-w-10 bg-muted px-2 py-2">
                <Checkbox
                  checked={allSelected}
                  onCheckedChange={(c) => setSelected(c ? new Set(data?.items.map((r) => r.id)) : new Set())}
                  aria-label="Select all on page"
                />
              </th>
              <th className="sticky left-10 z-[2] w-[72px] min-w-[72px] bg-muted px-1 py-2">
                <span className="sr-only">Actions</span>
              </th>
              {COLUMNS.map((c) => (
                <th key={c.key} className={cn("px-2 py-2 font-medium whitespace-nowrap", c.className === STICKY_NAME && "sticky left-[112px] z-[2] bg-muted shadow-[inset_-1px_0_0_var(--border)]")}>
                  {c.sort ? (
                    <button
                      className="inline-flex items-center gap-1 hover:text-foreground"
                      onClick={() => setSort(sort === c.sort ? `-${c.sort}` : sort === `-${c.sort}` ? c.sort! : `-${c.sort}`)}
                    >
                      {c.label}
                      {sort === c.sort && <ArrowUp className="size-3" />}
                      {sort === `-${c.sort}` && <ArrowDown className="size-3" />}
                    </button>
                  ) : (
                    c.label
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data?.items.map((r) => (
              <tr key={r.id} className={cn("group border-t align-middle hover:bg-muted", r.do_not_contact && "opacity-60")}>
                <td className="sticky left-0 z-[1] w-10 min-w-10 bg-background px-2 py-1.5 group-hover:bg-muted">
                  <Checkbox
                    checked={selected.has(r.id)}
                    onCheckedChange={(c) =>
                      setSelected((s) => {
                        const n = new Set(s);
                        if (c) n.add(r.id);
                        else n.delete(r.id);
                        return n;
                      })
                    }
                    aria-label={`Select ${r.name}`}
                  />
                </td>
                <td className="sticky left-10 z-[1] w-[72px] min-w-[72px] bg-background px-1 py-1.5 group-hover:bg-muted">
                  {hasRole(user, "manager", "rm") && (
                    <Button variant="ghost" size="icon-xs" aria-label={`Email ${r.name}`} title="Email distributor" onClick={() => setEmailTo([r.id])}>
                      <Mail />
                    </Button>
                  )}
                  <RowActions row={r} canAssign={hasRole(user, "manager")} tracks={hasRole(user, "manager", "rm") ? tracks : []}
                    onPick={(kind) => setQuick({ row: r, kind })} onSend={(trackId) => setSendTo({ ids: [r.id], name: r.name, trackId })} />
                </td>
                {COLUMNS.map((c) => (
                  <td key={c.key} className={cn("px-2 py-1.5 whitespace-nowrap", c.className)}>
                    <Cell col={c} row={r} />
                  </td>
                ))}
              </tr>
            ))}
            {data && !data.items.length && (
              <tr>
                <td colSpan={COLUMNS.length + 2} className="p-8 text-center text-muted-foreground">
                  No prospects match. Run discovery or import AMFI data to populate the database.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="text-muted-foreground">{data ? `${data.total.toLocaleString("en-IN")} prospects` : "Loading…"}</span>
        <div className="flex items-center gap-2">
          <NativeSelect value={pageSize} onChange={(v) => { setPageSize(Number(v)); setPage(1); }} options={[25, 50, 100, 250].map((n) => ({ value: n, label: `${n} / page` }))} />
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            Previous
          </Button>
          <span className="tabular-nums">
            {page} / {pages}
          </span>
          <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            Next
          </Button>
        </div>
      </div>

      <BulkEditDialog open={bulkOpen} onOpenChange={setBulkOpen} ids={[...selected]} meta={meta} rmOptions={rmOptions} onDone={load} />
      <AddProspectDialog open={addOpen} onOpenChange={setAddOpen} onDone={load} />
      <QuickActionDialog action={quick} onClose={() => setQuick(null)} meta={meta} rmOptions={rmOptions} onDone={load} />
      <EnrollDialog open={!!sendTo} onClose={() => setSendTo(null)} orgIds={sendTo?.ids ?? []} orgName={sendTo?.name} tracks={tracks}
        initialTrackId={sendTo?.trackId} onDone={load} />
      <DirectEmailDialog open={!!emailTo} onClose={() => setEmailTo(null)} orgIds={emailTo ?? []} onDone={load} />
    </>
  );
}

function RowActions({ row, canAssign, tracks, onPick, onSend }: {
  row: ProspectRow; canAssign: boolean; tracks: CommTrack[]; onPick: (k: QuickAction["kind"]) => void; onSend: (trackId: number) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" aria-label={`Actions for ${row.name}`} />}>
        <MoreHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-52">
        <DropdownMenuItem onClick={() => onPick("meeting")}><Users /> Log meeting</DropdownMenuItem>
        <DropdownMenuItem onClick={() => onPick("call")}><Phone /> Log call</DropdownMenuItem>
        <DropdownMenuItem onClick={() => onPick("note")}><NotebookPen /> Add note</DropdownMenuItem>
        <DropdownMenuItem onClick={() => onPick("follow_up")}><CalendarClock /> Schedule follow-up</DropdownMenuItem>
        <DropdownMenuItem onClick={() => onPick("status")}><Workflow /> Change outreach status</DropdownMenuItem>
        {canAssign && <DropdownMenuItem onClick={() => onPick("rm")}><UserCog /> Assign RM</DropdownMenuItem>}
        {tracks.some((t) => t.is_active) && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger><Send /> Send communication</DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-60">
                {tracks.filter((t) => t.is_active).map((t) => (
                  <DropdownMenuItem key={t.id} onClick={() => onSend(t.id)}>{t.name}</DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem render={<Link href={`/prospects/${row.id}`} />}><OpenIcon /> Open prospect</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const QUICK_TITLES: Record<QuickAction["kind"], string> = {
  meeting: "Log meeting", call: "Log call", note: "Add note", follow_up: "Schedule follow-up", status: "Change outreach status", rm: "Assign RM",
};

function QuickActionDialog({ action, onClose, meta, rmOptions, onDone }: {
  action: QuickAction | null; onClose: () => void; meta: Meta | null;
  rmOptions: { value: number; label: string }[]; onDone: () => void;
}) {
  const [note, setNote] = useState("");
  const [status, setStatus] = useState("");
  const [follow, setFollow] = useState("");
  const [rm, setRm] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setNote("");
    setStatus("");
    setFollow("");
    setRm(action?.row.assigned_rm_id ? String(action.row.assigned_rm_id) : "");
  }, [action]);

  if (!action) return null;
  const { row, kind } = action;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (kind === "status" && !status) return toast.error("Choose a status");
    if (kind === "follow_up" && !follow) return toast.error("Choose a follow-up date");
    setBusy(true);
    try {
      if (kind === "rm") {
        const r = await api<{ updated: number; errors: Record<string, string> }>("/prospects/bulk-update", {
          method: "POST", json: { ids: [row.id], changes: { assigned_rm_id: rm ? Number(rm) : null } },
        });
        const err = Object.values(r.errors)[0];
        if (err) throw new Error(err);
      } else {
        await api(`/prospects/${row.id}/activities`, {
          method: "POST",
          json: {
            activity_type: kind === "status" ? "status_change" : kind,
            note: note.trim() || null,
            to_status: status || null,
            follow_up_at: follow ? `${follow}T09:00:00` : null,
          },
        });
      }
      toast.success(`${QUICK_TITLES[kind]}: saved for ${row.name}`);
      onClose();
      onDone();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{QUICK_TITLES[kind]}</DialogTitle>
          <DialogDescription>
            {row.name} · {row.prospect_code} · currently {row.pipeline_status}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-3">
          {kind === "rm" ? (
            <>
              <Label>Relationship manager</Label>
              <NativeSelect className="w-full" value={rm} onChange={setRm} placeholder="Unassigned" options={rmOptions} />
            </>
          ) : (
            <>
              <Label>{kind === "status" ? "New outreach status" : "Move outreach status to (optional)"}</Label>
              <NativeSelect className="w-full" value={status} onChange={setStatus} placeholder="Keep current status" options={meta?.pipeline_statuses ?? []} />
              <Label htmlFor="qa-note">{kind === "meeting" ? "Meeting notes" : kind === "call" ? "Call notes" : "Note"}</Label>
              <Textarea id="qa-note" value={note} onChange={(e) => setNote(e.target.value)} />
              <Label htmlFor="qa-follow">Follow-up date{kind === "follow_up" ? " *" : ""}</Label>
              <Input id="qa-follow" type="date" value={follow} onChange={(e) => setFollow(e.target.value)} />
            </>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function BulkEditDialog({ open, onOpenChange, ids, meta, rmOptions, onDone }: {
  open: boolean; onOpenChange: (o: boolean) => void; ids: number[]; meta: Meta | null;
  rmOptions: { value: number; label: string }[]; onDone: () => void;
}) {
  const [rm, setRm] = useState("");
  const [status, setStatus] = useState("");
  const [category, setCategory] = useState("");
  const [remarks, setRemarks] = useState("");
  const [busy, setBusy] = useState(false);

  async function apply() {
    const changes: Record<string, unknown> = {};
    if (rm) changes.assigned_rm_id = rm === "none" ? null : Number(rm);
    if (status) changes.pipeline_status = status;
    if (category) changes.category = category;
    if (remarks) changes.remarks = remarks;
    if (!Object.keys(changes).length) return toast.error("Choose at least one change");
    setBusy(true);
    try {
      const r = await api<{ updated: number; errors: Record<string, string> }>("/prospects/bulk-update", { method: "POST", json: { ids, changes } });
      const errs = Object.entries(r.errors);
      toast.success(`Updated ${r.updated} prospects`);
      if (errs.length) toast.error(`${errs.length} not updated: ${errs.slice(0, 3).map(([k, v]) => `#${k}: ${v}`).join("; ")}`);
      onOpenChange(false);
      onDone();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Bulk edit {ids.length} prospects</DialogTitle>
        </DialogHeader>
        <div className="grid gap-3">
          <Label>Assign RM</Label>
          <NativeSelect value={rm} onChange={setRm} placeholder="No change" options={[{ value: "none", label: "Unassign" }, ...rmOptions]} />
          <Label>Outreach status</Label>
          <NativeSelect value={status} onChange={setStatus} placeholder="No change" options={meta?.pipeline_statuses ?? []} />
          <Label>Primary category</Label>
          <NativeSelect value={category} onChange={setCategory} placeholder="No change" options={meta?.categories ?? []} />
          <Label>Remarks (replaces existing)</Label>
          <Textarea value={remarks} onChange={(e) => setRemarks(e.target.value)} />
          <p className="text-xs text-muted-foreground">Outreach statuses are refused for suppressed or unapproved records; those are reported individually.</p>
        </div>
        <DialogFooter>
          <Button onClick={apply} disabled={busy}>{busy ? "Applying…" : "Apply"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AddProspectDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const empty = { name: "", website: "", phone: "", email: "", address: "", city: "", arn: "", contact_person: "", designation: "", source_url: "", remarks: "" };
  const [f, setF] = useState(empty);
  const [busy, setBusy] = useState(false);
  const field = (k: keyof typeof empty, label: string, required = false) => (
    <div className="space-y-1">
      <Label htmlFor={`add-${k}`}>{label}{required && " *"}</Label>
      <Input id={`add-${k}`} value={f[k]} required={required} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
    </div>
  );

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const body = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim() || null]));
      const r = await api<{ id: number; created: boolean; matched_on: string | null }>("/prospects", { method: "POST", json: body });
      toast.success(r.created ? "Prospect created" : `Matched existing prospect (by ${r.matched_on}); details merged`);
      setF(empty);
      onOpenChange(false);
      onDone();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Add prospect manually</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
          {field("name", "Company / distributor name", true)}
          {field("source_url", "Source URL (where you found this)", true)}
          {field("website", "Website")}
          {field("city", "City / locality")}
          {field("phone", "Business phone")}
          {field("email", "Business email")}
          {field("arn", "ARN (claimed — verify separately)")}
          {field("address", "Business address")}
          {field("contact_person", "Contact person")}
          {field("designation", "Designation")}
          <div className="sm:col-span-2">{field("remarks", "Remarks")}</div>
          <DialogFooter className="sm:col-span-2">
            <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
