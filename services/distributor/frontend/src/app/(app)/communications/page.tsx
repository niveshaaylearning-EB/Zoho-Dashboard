"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Mail, MessageCircle, Paperclip, Pencil, RefreshCw, Send, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Empty, NativeSelect, PageHeader, Stat, StatusBadge, fmtDate } from "@/components/app/bits";
import { stepWhen } from "@/components/app/enroll-dialog";
import { hasRole, useCurrentUser } from "@/components/app/shell";
import { api, qs } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { CommEnrollmentRow, CommMessageRow, CommStatus, CommStep, CommTrack, Page, WaTemplate } from "@/lib/types";

const PLACEHOLDERS = ["contact_name", "company", "city", "arn", "rm_name", "rm_email", "month", "sender_name"];
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export default function CommunicationsPage() {
  const user = useCurrentUser();
  const canManage = hasRole(user, "manager");
  const [status, setStatus] = useState<CommStatus | null>(null);
  const [tracks, setTracks] = useState<CommTrack[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const load = useCallback(() => {
    api<CommStatus>("/comm/status").then(setStatus).catch((e) => toast.error(e.message));
    api<CommTrack[]>("/comm/tracks").then((t) => {
      setTracks(t);
      setSelectedId((id) => id ?? t[0]?.id ?? null);
    });
  }, []);
  useEffect(load, [load]);
  const track = tracks.find((t) => t.id === selectedId);

  async function processNow() {
    try {
      const r = await api<Record<string, number | boolean>>("/comm/process-now", { method: "POST" });
      // The pass runs in the background: the reply says it started, or gives its counts if it already ended.
      if (r.sending) toast.success("Sending due messages in the background; they appear in the log as they go out");
      else if (r.busy) toast.success("A sending pass is already running; due messages are on their way");
      else toast.success(`Checked ${r.processed} due: ${r.sent} sent, ${r.skipped} skipped, ${r.failed} failed, ${r.held} waiting`);
      load();
      setTimeout(load, 5000);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <>
      <PageHeader
        title="Send Communication"
        description="Email and WhatsApp programmes for distributors. Add a distributor from the ⋯ menu in the Prospect Database; due messages go out automatically every minute."
        actions={canManage && <Button size="sm" variant="outline" onClick={processNow}><Send /> Send due messages now</Button>}
      />

      {status && (
        <div className="mb-4 grid gap-3 sm:grid-cols-3">
          <Stat label="Email" value={<StatusBadge status={status.email ? "Configured" : "Not configured"} />}
            sub={status.email ? `${status.email_via === "zoho" ? "Zoho" : "SMTP"} · ${status.email_from} · ${status.sent_today.email}/${status.email_daily_limit} sent today` : "Emails wait until email is set up"} />
          <Stat label="WhatsApp" value={<StatusBadge status={status.whatsapp ? "Configured" : "Not configured"} />}
            sub={status.whatsapp ? `DoubleTick ${status.whatsapp_from} · ${status.sent_today.whatsapp}/${status.whatsapp_daily_limit} sent today · opted-in numbers only` : "WhatsApp steps are skipped until set up"} />
          <Stat label="Waiting" value={status.waiting.toLocaleString("en-IN")} sub="Enrolments held (setup, daily limit or paused track)" />
        </div>
      )}
      {status && (!status.email || !status.whatsapp) && <SetupNotice status={status} />}

      <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
        <nav className="flex gap-2 overflow-x-auto lg:flex-col" aria-label="Communications">
          {tracks.map((t) => (
            <button key={t.id} onClick={() => setSelectedId(t.id)}
              className={cn("min-w-48 rounded-lg border px-3 py-2 text-left text-sm transition-colors hover:bg-muted lg:min-w-0",
                t.id === selectedId && "border-foreground/30 bg-muted")}>
              <div className="flex items-center gap-2 font-medium">
                {t.name}
                {!t.is_active && <span className="text-xs font-normal text-muted-foreground">(paused)</span>}
              </div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                {t.kind === "recurring" ? `Recurring · ${t.recurrence}` : `${t.steps.filter((s) => s.is_active).length} messages`} · {t.enrollments.active} active · {t.messages.sent} sent
              </div>
            </button>
          ))}
        </nav>

        {track ? <TrackPanel key={track.id} track={track} canManage={canManage} onChange={load} /> : <Empty>No communications yet.</Empty>}
      </div>
    </>
  );
}

function SetupNotice({ status }: { status: CommStatus }) {
  return (
    <Card className="mb-4">
      <CardHeader>
        <CardTitle>Finish setup to start sending</CardTitle>
        <CardDescription>Add these to <code>backend/.env</code>, then restart start.bat. Nothing is sent or faked until a channel is set up.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm md:grid-cols-2">
        {!status.email && (
          <div>
            <div className="mb-1 font-medium">Email (Zoho, or a Microsoft 365 mailbox via SMTP)</div>
            <pre className="mb-2 overflow-x-auto rounded-md bg-muted p-2 text-xs">{`ZOHO_MAIL_API_KEY=Zoho-enczapikey <send-mail token>
EMAIL_FROM=partners@niveshaay.com`}</pre>
            <pre className="overflow-x-auto rounded-md bg-muted p-2 text-xs">{`SMTP_HOST=smtp.office365.com
SMTP_PORT=587
SMTP_USER=partners@niveshaay.com
SMTP_PASSWORD=<mailbox or app password>
EMAIL_FROM=partners@niveshaay.com
EMAIL_FROM_NAME=Niveshaay Partnerships
EMAIL_REPLY_TO=partners@niveshaay.com`}</pre>
            <p className="mt-1 text-xs text-muted-foreground">Microsoft 365 needs &quot;Authenticated SMTP&quot; enabled for that mailbox (admin centre). Start with a low daily limit (EMAIL_DAILY_LIMIT, default 200).</p>
          </div>
        )}
        {!status.whatsapp && (
          <div>
            <div className="mb-1 font-medium">WhatsApp (DoubleTick)</div>
            <pre className="overflow-x-auto rounded-md bg-muted p-2 text-xs">{`DOUBLETICK_API_KEY=<same key as the PF performance dashboard>
DOUBLETICK_FROM=+917859870559`}</pre>
            <p className="mt-1 text-xs text-muted-foreground">Each WhatsApp message must use a template approved in DoubleTick, and goes only to distributors who opted in.</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function TrackPanel({ track, canManage, onChange }: { track: CommTrack; canManage: boolean; onChange: () => void }) {
  const [editing, setEditing] = useState<Partial<CommStep> | null>(null);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {track.name}
          <span className="text-xs font-normal text-muted-foreground">{track.kind === "recurring" ? "Recurring" : "Sequence"}</span>
        </CardTitle>
        <CardDescription>{track.description}</CardDescription>
        <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1 text-xs text-muted-foreground">
          <span>{track.enrollments.active} active</span><span>{track.enrollments.completed} completed</span><span>{track.enrollments.stopped} stopped</span>
          <span>{track.messages.sent} sent</span><span>{track.messages.skipped} skipped</span><span>{track.messages.failed} failed</span>
        </div>
      </CardHeader>
      <CardContent>
        <Tabs defaultValue="messages">
          <TabsList>
            <TabsTrigger value="messages">Messages</TabsTrigger>
            <TabsTrigger value="distributors">Distributors</TabsTrigger>
            <TabsTrigger value="log">Delivery log</TabsTrigger>
            <TabsTrigger value="schedule">Schedule</TabsTrigger>
          </TabsList>

          <TabsContent value="messages" className="mt-3 space-y-2">
            {track.steps.map((s) => <StepCard key={s.id} track={track} step={s} canManage={canManage} onEdit={() => setEditing(s)} onChange={onChange} />)}
            {!track.steps.length && <Empty>No messages yet.</Empty>}
            {canManage && (
              <div className="flex gap-2 pt-1">
                <Button size="sm" variant="outline" onClick={() => setEditing({ channel: "email", delay_days: 0, body: "", wa_params: [] })}><Mail /> Add email</Button>
                <Button size="sm" variant="outline" onClick={() => setEditing({ channel: "whatsapp", delay_days: 0, body: "", wa_params: [], wa_language: "en" })}><MessageCircle /> Add WhatsApp</Button>
              </div>
            )}
            <p className="pt-1 text-xs text-muted-foreground">
              Personalise with {PLACEHOLDERS.map((p) => `{{${p}}}`).join(", ")}. Every email ends with the regulatory footer and an unsubscribe line.
            </p>
          </TabsContent>

          <TabsContent value="distributors" className="mt-3"><Enrollments track={track} onChange={onChange} /></TabsContent>
          <TabsContent value="log" className="mt-3"><DeliveryLog trackId={track.id} /></TabsContent>
          <TabsContent value="schedule" className="mt-3"><ScheduleForm track={track} canManage={canManage} onChange={onChange} /></TabsContent>
        </Tabs>
      </CardContent>
      {editing && <StepDialog track={track} step={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); onChange(); }} />}
    </Card>
  );
}

function StepCard({ track, step, canManage, onEdit, onChange }: { track: CommTrack; step: CommStep; canManage: boolean; onEdit: () => void; onChange: () => void }) {
  const file = useRef<HTMLInputElement>(null);

  async function upload(f: File) {
    const fd = new FormData();
    fd.append("file", f);
    try {
      await api(`/comm/steps/${step.id}/attachment`, { method: "POST", body: fd });
      toast.success(`Attached ${f.name}`);
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  async function call(path: string, method: "DELETE", ok: string) {
    try {
      await api(path, { method });
      toast.success(ok);
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <div className={cn("rounded-lg border p-3 text-sm", !step.is_active && "opacity-50")}>
      <div className="flex flex-wrap items-center gap-2">
        {step.channel === "email" ? <Mail className="size-4" /> : <MessageCircle className="size-4" />}
        <span className="font-medium">{step.channel === "email" ? "Email" : "WhatsApp"}</span>
        <span className="text-xs text-muted-foreground">· {stepWhen(track, step.delay_days)}{!step.is_active && " · off"}</span>
        {canManage && (
          <div className="ml-auto flex gap-1">
            <input ref={file} type="file" className="hidden" accept=".pdf,.png,.jpg,.jpeg,.xlsx,.docx"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ""; }} />
            <Button size="icon-xs" variant="ghost" aria-label="Attach file" onClick={() => file.current?.click()}><Paperclip /></Button>
            <Button size="icon-xs" variant="ghost" aria-label="Edit message" onClick={onEdit}><Pencil /></Button>
            <Button size="icon-xs" variant="ghost" aria-label="Delete message"
              onClick={() => confirm("Delete this message?") && call(`/comm/steps/${step.id}`, "DELETE", "Message removed")}><Trash2 /></Button>
          </div>
        )}
      </div>
      {step.channel === "email" ? <div className="mt-2 font-medium">{step.subject}</div>
        : <>
          <div className="mt-2 text-xs text-muted-foreground">Template <code>{step.wa_template_name ?? "—"}</code> ({step.wa_language}) · variables: {step.wa_params.map((p) => `{{${p}}}`).join(", ") || "none"}</div>
          <div className={cn("mt-1 inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs",
            step.wa_problem ? "bg-amber-500/10 text-amber-700 dark:text-amber-400" : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400")}>
            {step.wa_problem ? <AlertTriangle className="size-3" /> : <CheckCircle2 className="size-3" />}
            {step.wa_problem ?? "Ready to send via DoubleTick"}
          </div>
        </>}
      <p className="mt-1 line-clamp-4 whitespace-pre-wrap text-muted-foreground">{step.body}</p>
      {step.attachment_name && (
        <div className="mt-2 inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs">
          <Paperclip className="size-3" /> {step.attachment_name}
          {canManage && <button aria-label="Remove attachment" onClick={() => call(`/comm/steps/${step.id}/attachment`, "DELETE", "Attachment removed")}><X className="size-3" /></button>}
        </div>
      )}
    </div>
  );
}

function StepDialog({ track, step, onClose, onSaved }: { track: CommTrack; step: Partial<CommStep>; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    channel: step.channel ?? "email", delay_days: String(step.delay_days ?? 0), subject: step.subject ?? "", body: step.body ?? "",
    wa_template_name: step.wa_template_name ?? "", wa_language: step.wa_language ?? "en", wa_params: (step.wa_params ?? []).join(", "),
    is_active: step.is_active ?? true,
  });
  const [busy, setBusy] = useState(false);
  const email = f.channel === "email";
  const [templates, setTemplates] = useState<{ configured: boolean; items: WaTemplate[]; error: string | null } | null>(null);
  const loadTemplates = useCallback((refresh = false) => {
    api<{ configured: boolean; items: WaTemplate[]; error: string | null }>(`/comm/whatsapp/templates${refresh ? "?refresh=true" : ""}`)
      .then(setTemplates).catch((e) => toast.error(e.message));
  }, []);
  useEffect(() => { if (!email) loadTemplates(); }, [email, loadTemplates]);
  const tpl = templates?.items.find((t) => t.name === f.wa_template_name);
  const paramCount = f.wa_params.split(",").map((p) => p.trim()).filter(Boolean).length;

  function pickTemplate(name: string) {
    const t = templates?.items.find((x) => x.name === name);
    setF((cur) => ({ ...cur, wa_template_name: name, wa_language: t?.language ?? cur.wa_language, body: t?.text || cur.body }));
  }

  async function save() {
    setBusy(true);
    try {
      const body = {
        channel: f.channel, delay_days: Number(f.delay_days) || 0, subject: email ? f.subject : null, body: f.body,
        wa_template_name: email ? null : f.wa_template_name.trim() || null, wa_language: f.wa_language || "en",
        wa_params: email ? [] : f.wa_params.split(",").map((p) => p.trim().replace(/[{}]/g, "")).filter(Boolean), is_active: f.is_active,
      };
      await api(step.id ? `/comm/steps/${step.id}` : `/comm/tracks/${track.id}/steps`, { method: step.id ? "PUT" : "POST", json: body });
      toast.success("Message saved");
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader><DialogTitle>{step.id ? "Edit" : "New"} {email ? "email" : "WhatsApp message"}</DialogTitle></DialogHeader>
        <div className="grid gap-3">
          {track.kind === "sequence" && (
            <div className="grid gap-1">
              <Label htmlFor="st-delay">Send on day (0 = immediately when added)</Label>
              <Input id="st-delay" type="number" min={0} className="w-32" value={f.delay_days} onChange={(e) => setF({ ...f, delay_days: e.target.value })} />
            </div>
          )}
          {email ? (
            <div className="grid gap-1">
              <Label htmlFor="st-subject">Subject</Label>
              <Input id="st-subject" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} />
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-[1fr_100px]">
              <div className="grid gap-1">
                <Label className="flex items-center gap-2">
                  Approved DoubleTick template
                  <button type="button" className="text-muted-foreground hover:text-foreground" aria-label="Refresh templates" onClick={() => loadTemplates(true)}><RefreshCw className="size-3" /></button>
                </Label>
                <NativeSelect value={f.wa_template_name} onChange={pickTemplate} placeholder="Choose a template…"
                  options={[
                    ...(f.wa_template_name && !tpl ? [{ value: f.wa_template_name, label: `${f.wa_template_name} (not approved yet)` }] : []),
                    ...(templates?.items ?? []).map((t) => ({
                      value: t.name,
                      label: `${t.name} · ${t.category?.toLowerCase() ?? ""} · ${t.variables} variable${t.variables === 1 ? "" : "s"}${t.header ? ` · ${t.header.toLowerCase()} header` : ""}`,
                    })),
                  ]} />
                {templates && !templates.configured && <span className="text-xs text-muted-foreground">DoubleTick is not set up, so the approved list can&apos;t be loaded.</span>}
                {templates?.error && <span className="text-xs text-destructive">{templates.error}</span>}
                {templates?.configured && !templates.error && !tpl && (
                  <span className="text-xs text-amber-700 dark:text-amber-400">Create and get this template approved in DoubleTick first; until then this step is skipped.</span>
                )}
                {tpl && tpl.variables !== paramCount && (
                  <span className="text-xs text-amber-700 dark:text-amber-400">This template has {tpl.variables} variable{tpl.variables === 1 ? "" : "s"}; fill exactly {tpl.variables} below.</span>
                )}
                {tpl?.header && tpl.header !== "TEXT" && (
                  <span className="text-xs text-muted-foreground">Has a {tpl.header.toLowerCase()} header: attach the file to this step (📎).</span>
                )}
              </div>
              <div className="grid gap-1">
                <Label htmlFor="st-lang">Language</Label>
                <Input id="st-lang" value={f.wa_language} onChange={(e) => setF({ ...f, wa_language: e.target.value })} />
              </div>
              <div className="grid gap-1 sm:col-span-2">
                <Label htmlFor="st-params">Template variables in order ({"{{1}}"}, {"{{2}}"}, …)</Label>
                <Input id="st-params" placeholder="contact_name, rm_name" value={f.wa_params} onChange={(e) => setF({ ...f, wa_params: e.target.value })} />
              </div>
            </div>
          )}
          <div className="grid gap-1">
            <Label htmlFor="st-body">{email ? "Message" : "Template text (for reference and the preview; DoubleTick sends the approved version)"}</Label>
            <Textarea id="st-body" rows={10} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} />
          </div>
          <label className="flex items-center gap-2 text-sm"><Checkbox checked={f.is_active} onCheckedChange={(v) => setF({ ...f, is_active: !!v })} /> Active</label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={save} disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Enrollments({ track, onChange }: { track: CommTrack; onChange: () => void }) {
  const [status, setStatus] = useState("active");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page<CommEnrollmentRow> | null>(null);
  const load = useCallback(() => {
    api<Page<CommEnrollmentRow>>(`/comm/tracks/${track.id}/enrollments${qs({ status, page, page_size: 50 })}`).then(setData).catch((e) => toast.error(e.message));
  }, [track.id, status, page]);
  useEffect(load, [load]);
  const total = track.steps.filter((s) => s.is_active).length;

  async function stop(id: number) {
    try {
      await api(`/comm/enrollments/${id}/stop`, { method: "POST" });
      toast.success("Stopped; no further messages will be sent");
      load();
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <>
      <div className="mb-2 flex items-center gap-2">
        <NativeSelect value={status} onChange={(v) => { setStatus(v); setPage(1); }} placeholder="All"
          options={[{ value: "active", label: "Active" }, { value: "completed", label: "Completed" }, { value: "stopped", label: "Stopped" }]} />
        <span className="text-sm text-muted-foreground">{data?.total.toLocaleString("en-IN") ?? "…"} distributors</span>
      </div>
      {data && !data.items.length ? (
        <Empty>No distributors here yet. Use the ⋯ menu → Send communication in the Prospect Database.</Empty>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead className="bg-muted text-left text-xs text-muted-foreground">
              <tr>{["Distributor", "Email", "Mobile", "Status", "Progress", "Next send", "Last sent", ""].map((h) => <th key={h} className="px-2 py-2 font-medium whitespace-nowrap">{h}</th>)}</tr>
            </thead>
            <tbody>
              {data?.items.map((e) => (
                <tr key={e.id} className="border-t align-middle">
                  <td className="px-2 py-1.5"><Link className="font-medium hover:underline" href={`/prospects/${e.organization_id}`}>{e.name}</Link>
                    <div className="text-xs text-muted-foreground">{e.prospect_code} · {e.city ?? "—"}</div></td>
                  <td className="px-2 py-1.5 whitespace-nowrap">{e.email ?? "—"}</td>
                  <td className="px-2 py-1.5 whitespace-nowrap">{e.mobile ?? "—"}{e.mobile && <div className="text-xs text-muted-foreground">{e.whatsapp_opt_in ? "WhatsApp opted in" : "no WhatsApp opt-in"}</div>}</td>
                  <td className="px-2 py-1.5"><StatusBadge status={e.status === "active" && e.waiting_reason ? "waiting" : e.status} />
                    {(e.waiting_reason || e.stopped_reason) && <div className="max-w-56 text-xs text-muted-foreground">{e.waiting_reason ?? e.stopped_reason}</div>}</td>
                  <td className="px-2 py-1.5 whitespace-nowrap tabular-nums">{track.kind === "recurring" ? "—" : `${Math.min(e.step_index, total)} / ${total}`}</td>
                  <td className="px-2 py-1.5 whitespace-nowrap">{fmtDate(e.next_due_at, true)}</td>
                  <td className="px-2 py-1.5 whitespace-nowrap">{fmtDate(e.last_sent_at, true)}</td>
                  <td className="px-2 py-1.5">{e.status === "active" && <Button size="xs" variant="outline" onClick={() => stop(e.id)}>Stop</Button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.total > data.page_size && (
        <div className="mt-2 flex items-center gap-2 text-sm">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <span className="tabular-nums">{page} / {Math.ceil(data.total / data.page_size)}</span>
          <Button size="sm" variant="outline" disabled={page * data.page_size >= data.total} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      )}
    </>
  );
}

function DeliveryLog({ trackId, organizationId }: { trackId?: number; organizationId?: number }) {
  const [status, setStatus] = useState("");
  const [data, setData] = useState<Page<CommMessageRow> | null>(null);
  useEffect(() => {
    api<Page<CommMessageRow>>(`/comm/messages${qs({ track_id: trackId, organization_id: organizationId, status, page_size: 100 })}`).then(setData).catch((e) => toast.error(e.message));
  }, [trackId, organizationId, status]);

  return (
    <>
      <div className="mb-2 flex items-center gap-2">
        <NativeSelect value={status} onChange={setStatus} placeholder="All results" options={["sent", "skipped", "failed"]} />
        <span className="text-sm text-muted-foreground">{data?.total.toLocaleString("en-IN") ?? "…"} messages</span>
      </div>
      {data && !data.items.length ? <Empty>Nothing sent yet.</Empty> : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead className="bg-muted text-left text-xs text-muted-foreground">
              <tr>{["When", "Distributor", "Channel", "To", "Message", "Result"].map((h) => <th key={h} className="px-2 py-2 font-medium whitespace-nowrap">{h}</th>)}</tr>
            </thead>
            <tbody>
              {data?.items.map((m) => (
                <tr key={m.id} className="border-t align-middle">
                  <td className="px-2 py-1.5 whitespace-nowrap">{fmtDate(m.created_at, true)}</td>
                  <td className="px-2 py-1.5"><Link className="hover:underline" href={`/prospects/${m.organization_id}`}>{m.name}</Link></td>
                  <td className="px-2 py-1.5 whitespace-nowrap">{m.channel === "email" ? "Email" : "WhatsApp"}</td>
                  <td className="px-2 py-1.5 whitespace-nowrap">{m.recipient ?? "—"}</td>
                  <td className="px-2 py-1.5"><div className="line-clamp-2 max-w-72">{m.subject ?? "—"}</div></td>
                  <td className="px-2 py-1.5"><StatusBadge status={m.status} />{m.detail && <div className="max-w-64 text-xs text-muted-foreground">{m.detail}</div>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function ScheduleForm({ track, canManage, onChange }: { track: CommTrack; canManage: boolean; onChange: () => void }) {
  const [f, setF] = useState({
    is_active: track.is_active, send_hour: String(track.send_hour), recurrence: track.recurrence ?? "monthly",
    recurrence_day: String(track.recurrence_day ?? 1), send_on_enroll: track.send_on_enroll,
  });
  const recurring = track.kind === "recurring";

  async function save() {
    try {
      await api(`/comm/tracks/${track.id}`, {
        method: "PUT",
        json: { is_active: f.is_active, send_hour: Number(f.send_hour), send_on_enroll: f.send_on_enroll,
          ...(recurring ? { recurrence: f.recurrence, recurrence_day: Number(f.recurrence_day) } : {}) },
      });
      toast.success("Schedule saved");
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  async function sendNow() {
    if (!confirm(`Send the current ${track.name} messages to all ${track.enrollments.active} active distributors now?`)) return;
    try {
      const r = await api<{ queued: number }>(`/comm/tracks/${track.id}/send-now`, { method: "POST" });
      await api("/comm/process-now", { method: "POST" });
      toast.success(`Sending to ${r.queued} distributors`);
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <div className="grid max-w-lg gap-3 text-sm">
      <label className="flex items-center gap-2"><Checkbox disabled={!canManage} checked={f.is_active} onCheckedChange={(v) => setF({ ...f, is_active: !!v })} />
        Active (when paused, nothing is sent and distributors can&apos;t be added)</label>
      {recurring && (
        <>
          <div className="grid gap-1">
            <Label>Repeat</Label>
            <NativeSelect disabled={!canManage} value={f.recurrence} onChange={(v) => setF({ ...f, recurrence: v as typeof f.recurrence })}
              options={[{ value: "daily", label: "Daily" }, { value: "weekly", label: "Weekly" }, { value: "monthly", label: "Monthly" }]} />
          </div>
          {f.recurrence === "weekly" && (
            <div className="grid gap-1">
              <Label>Day of week</Label>
              <NativeSelect disabled={!canManage} value={f.recurrence_day} onChange={(v) => setF({ ...f, recurrence_day: v })} options={WEEKDAYS.map((d, i) => ({ value: i, label: d }))} />
            </div>
          )}
          {f.recurrence === "monthly" && (
            <div className="grid gap-1">
              <Label>Day of month (1–28)</Label>
              <Input disabled={!canManage} type="number" min={1} max={28} className="w-24" value={f.recurrence_day} onChange={(e) => setF({ ...f, recurrence_day: e.target.value })} />
            </div>
          )}
          <label className="flex items-center gap-2"><Checkbox disabled={!canManage} checked={f.send_on_enroll} onCheckedChange={(v) => setF({ ...f, send_on_enroll: !!v })} />
            Send the current edition immediately when a distributor is added</label>
        </>
      )}
      <div className="grid gap-1">
        <Label>Send time for scheduled messages (IST hour, 0–23)</Label>
        <Input disabled={!canManage} type="number" min={0} max={23} className="w-24" value={f.send_hour} onChange={(e) => setF({ ...f, send_hour: e.target.value })} />
      </div>
      {canManage && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={save}>Save schedule</Button>
          {recurring && <Button size="sm" variant="outline" onClick={sendNow}><Send /> Send this edition to everyone now</Button>}
        </div>
      )}
      {recurring && <p className="text-xs text-muted-foreground">Each month, upload the new factsheet to the email step (paperclip on the Messages tab) before the send day.</p>}
    </div>
  );
}

