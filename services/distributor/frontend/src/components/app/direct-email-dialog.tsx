"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Eye, Mail, Paperclip, Pencil, Send, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/app/bits";
import { FORMAT_HINT, FormattedText, useSignatureLogo, type EmailSignature } from "@/components/app/email-format";
import { api } from "@/lib/api";

export type EmailTemplate = { id: number; name: string; subject: string; body: string; attachment_name: string | null; updated_at: string | null };
export type MailboxStatus = {
  configured: boolean;
  connected: boolean;
  account: string | null;
  connected_at: string | null;
  pending: { user_code?: string; verification_uri?: string; error?: string } | null;
};
type Recipient = {
  id: number; name: string | null; contact_name: string | null; first_name?: string; city?: string; arn?: string;
  email: string | null; needs_approval: boolean; problem: string | null;
};
type Preview = {
  from_email: string | null;
  from_name: string;
  templates: EmailTemplate[];
  mailbox: MailboxStatus;
  can_connect: boolean;
  recipients: Recipient[];
  bulk_allowed: boolean;
  can_approve: boolean;
  can_edit_templates: boolean;
  sent_today: number;
  daily_limit: number;
  per_minute: number;
  placeholders: string[];
  signature: EmailSignature;
};
type Result = { id: number; name: string | null; status: string; detail: string };
type Batch = { total: number; sent: number; failed: number; done: boolean; results: Result[] };
type AttachMode = "template" | "none" | "upload";

/** Connects the sender's own Microsoft 365 mailbox (Microsoft's device sign-in), so emails go from it. */
export function MailboxPanel({ address, status, canConnect, onChange }: {
  address: string | null; status: MailboxStatus; canConnect: boolean; onChange: (s: MailboxStatus) => void;
}) {
  const [code, setCode] = useState<{ user_code: string; verification_uri: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const waiting = !!code && !status.connected && !status.pending?.error;

  const refresh = useCallback(() => api<MailboxStatus>("/comm/direct-email/mailbox").then(onChange).catch(() => {}), [onChange]);
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(refresh, 3000);
    return () => clearInterval(t);
  }, [waiting, refresh]);
  useEffect(() => {
    if (status.connected && code) {
      setCode(null);
      toast.success(`Connected: emails go from ${status.account}`);
    }
  }, [status.connected, status.account, code]);

  async function connect() {
    setBusy(true);
    try {
      setCode(await api<{ user_code: string; verification_uri: string }>("/comm/direct-email/mailbox/connect", { method: "POST" }));
      refresh();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    if (!confirm(`Disconnect ${status.account}? Emails can't be sent until it is connected again.`)) return;
    try {
      onChange(await api<MailboxStatus>("/comm/direct-email/mailbox", { method: "DELETE" }));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  if (status.connected) {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-status-good/30 bg-status-good/10 px-3 py-2 text-sm">
        <CheckCircle2 className="size-4 text-status-good" />
        <span>Sending from <b>{status.account}</b>; every email is saved in its Outlook Sent Items.</span>
        {canConnect && <Button size="xs" variant="ghost" className="ml-auto" onClick={disconnect}>Disconnect</Button>}
      </div>
    );
  }
  return (
    <div className="grid gap-2 rounded-lg border border-status-warning/30 bg-status-warning/10 px-3 py-2 text-sm">
      {!status.configured ? (
        <span>The Microsoft app is not set up on the server, so the {address} mailbox can&apos;t be connected yet.</span>
      ) : code && !status.pending?.error ? (
        <span>
          Open <a className="font-medium underline" href={code.verification_uri} target="_blank" rel="noreferrer">{code.verification_uri}</a>,
          enter the code <b className="font-mono text-base tracking-wider">{code.user_code}</b> and sign in as <b>{address}</b>. This page updates by itself.
        </span>
      ) : (
        <>
          <span>Emails are sent from <b>{address}</b>&apos;s own mailbox, so they appear in its Sent Items. Connect it once to start.</span>
          {status.pending?.error && <span className="text-status-warning">{status.pending.error}</span>}
          {canConnect ? (
            <Button size="sm" className="w-fit" disabled={busy} onClick={connect}><Mail /> Connect {address}</Button>
          ) : (
            <span className="text-muted-foreground">Ask {address} or the admin to connect it (Email Templates page).</span>
          )}
        </>
      )}
    </div>
  );
}

/** Email distributor: a chosen email template, editable for this send, to one or many distributors. */
export function DirectEmailDialog({ open, onClose, orgIds, onDone }: { open: boolean; onClose: () => void; orgIds: number[]; onDone?: () => void }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [templateId, setTemplateId] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [mode, setMode] = useState<AttachMode>("template");
  const [file, setFile] = useState<File | null>(null);
  const [approve, setApprove] = useState(false);
  const [saveToTemplate, setSaveToTemplate] = useState(false);
  const [withSignature, setWithSignature] = useState(true);
  const [showPreview, setShowPreview] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<"" | "send" | "test">("");
  const [batch, setBatch] = useState<{ id: string; status: Batch | null; skipped: Result[] } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const idsKey = orgIds.join(",");
  const single = orgIds.length === 1;
  const tpl = preview?.templates.find((t) => String(t.id) === templateId);

  function applyTemplate(t: EmailTemplate | undefined) {
    setTemplateId(t ? String(t.id) : "");
    setSubject(t?.subject ?? "");
    setBody(t?.body ?? "");
    setMode(t?.attachment_name ? "template" : "none");
    setFile(null);
    setSaveToTemplate(false);
    setConfirming(false);
  }

  useEffect(() => {
    setPreview(null);
    setBatch(null);
    if (!open || !idsKey) return;
    setApprove(false);
    setWithSignature(true);
    setShowPreview(false);
    api<Preview>("/comm/direct-email/preview", { method: "POST", json: { organization_ids: idsKey.split(",").map(Number) } })
      .then((p) => {
        setPreview(p);
        applyTemplate(p.templates[0]);
      })
      .catch((e) => toast.error((e as Error).message));
  }, [open, idsKey]);

  // Progress of a send that is going out in the background.
  const batchId = batch?.id;
  const batchDone = batch?.status?.done;
  useEffect(() => {
    if (!batchId || batchDone) return;
    const poll = () => api<Batch>(`/comm/direct-email/batches/${batchId}`)
      .then((status) => setBatch((b) => (b && b.id === batchId ? { ...b, status } : b)))
      .catch(() => {});
    poll();
    const t = setInterval(poll, 2000);
    return () => clearInterval(t);
  }, [batchId, batchDone]);
  useEffect(() => {
    if (batchDone) onDone?.();
  }, [batchDone, onDone]);

  const recipients = preview?.recipients ?? [];
  const blocked = (r: Recipient) => !!r.problem || (r.needs_approval && !approve);
  const ready = recipients.filter((r) => !blocked(r));
  const needApproval = recipients.filter((r) => !r.problem && r.needs_approval);
  const attachmentName = mode === "template" ? tpl?.attachment_name : mode === "upload" ? file?.name : null;
  const left = preview ? Math.max(0, preview.daily_limit - preview.sent_today) : 0;
  const edited = !!tpl && (subject !== tpl.subject || body !== tpl.body || mode === "upload" || (mode === "none" && !!tpl.attachment_name));
  const testProblem = !preview ? "Loading…"
    : !preview.from_email ? "No sender address is set."
    : !preview.mailbox.connected ? `Connect the ${preview.from_email} mailbox first.`
    : !subject.trim() || !body.trim() ? "Add a subject and a message."
    : mode === "upload" && !file ? "Choose the file to attach, or remove the attachment."
    : !recipients.some((r) => r.email) ? (single ? recipients[0]?.problem ?? "No email address" : "None of the selected distributors has an email address.")
    : null;
  const problem = testProblem
    ?? (!single && !preview?.bulk_allowed ? "Sending to several distributors at once needs bulk-outreach approval in Settings & Compliance."
      : ready.length ? null
      : needApproval.length && preview?.can_approve ? `Tick "Approve" above to email ${single ? "this prospect" : "them"}.`
      : single ? recipients[0]?.problem ?? "Not yet approved in the Verification Queue"
      : "None of the selected distributors can be emailed yet.");
  const minutes = preview ? Math.ceil(ready.length / Math.max(1, preview.per_minute)) : 0;

  function form(test: boolean) {
    const f = new FormData();
    f.set("organization_ids", (test ? [ready[0] ?? recipients.find((r) => r.email)!] : ready).map((r) => r.id).join(","));
    f.set("subject", subject);
    f.set("body", body);
    if (templateId) f.set("template_id", templateId);
    f.set("attachment", mode === "template" && !templateId ? "none" : mode);
    f.set("approve", String(approve && needApproval.length > 0));
    f.set("test", String(test));
    f.set("save_to_template", String(saveToTemplate && !test && !!templateId));
    f.set("signature", String(withSignature));
    if (mode === "upload" && file) f.set("file", file);
    return f;
  }

  async function sendTest() {
    setBusy("test");
    try {
      const r = await api<{ test_sent_to: string }>("/comm/direct-email/send", { method: "POST", body: form(true) });
      toast.success(`Test sent to ${r.test_sent_to}`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function send() {
    setBusy("send");
    try {
      const r = await api<{ batch_id: string | null; queued: number; skipped: number; results: Result[] }>(
        "/comm/direct-email/send", { method: "POST", body: form(false) });
      if (r.batch_id) setBatch({ id: r.batch_id, status: null, skipped: r.results });
      else {
        toast.error(r.results.slice(0, 5).map((x) => `${x.name ?? `#${x.id}`}: ${x.detail}`).join("\n") || "Nothing was sent");
        setConfirming(false);
      }
    } catch (e) {
      toast.error((e as Error).message);
      setConfirming(false);
    } finally {
      setBusy("");
    }
  }

  const logoUrl = useSignatureLogo(0);
  const sample = recipients.find((r) => r.email) ?? recipients[0];
  const fill = (text: string) => text.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k: string) => {
    const v: Record<string, string | null | undefined> = {
      first_name: sample?.first_name, contact_name: sample?.contact_name, company: sample?.name, city: sample?.city, arn: sample?.arn,
      sender_name: preview?.from_name, rm_name: preview?.from_name,
    };
    return v[k] ?? m;
  });

  const setMailbox = useCallback((mailbox: MailboxStatus) => setPreview((p) => (p ? { ...p, mailbox } : p)), []);

  if (batch) {
    const s = batch.status;
    const issues = [...batch.skipped, ...(s?.results.filter((x) => x.status !== "sent") ?? [])];
    return (
      <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{s?.done ? "Done" : "Sending…"}</DialogTitle>
            <DialogDescription>
              {s ? `${s.sent} sent${s.failed ? `, ${s.failed} failed` : ""} of ${s.total}` : "Starting…"}
              {!s?.done && " · about 2–3 seconds each (Microsoft's limit). You can close this window; sending carries on."}
            </DialogDescription>
          </DialogHeader>
          <Progress value={s ? ((s.sent + s.failed) / Math.max(1, s.total)) * 100 : 0} />
          {issues.length > 0 && (
            <ul className="max-h-48 space-y-0.5 overflow-y-auto text-sm">
              {issues.map((x, i) => (
                <li key={i} className="flex gap-2"><span className="truncate">{x.name ?? `#${x.id}`}</span>
                  <span className="ml-auto shrink-0 text-status-warning">{x.status === "failed" ? "Failed: " : "Skipped: "}{x.detail}</span></li>
              ))}
            </ul>
          )}
          <DialogFooter><Button onClick={onClose}>{s?.done ? "Close" : "Close (keep sending)"}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{single ? "Email distributor" : `Email ${orgIds.length} distributors`}</DialogTitle>
          <DialogDescription>
            {preview ? <>From <b>{preview.from_name}</b> &lt;{preview.from_email ?? "not set"}&gt;; replies come to this mailbox.</> : "Loading…"}
          </DialogDescription>
        </DialogHeader>

        {preview && (
          <div className="grid max-h-[65vh] gap-3 overflow-y-auto pr-1">
            <MailboxPanel address={preview.from_email} status={preview.mailbox} canConnect={preview.can_connect} onChange={setMailbox} />
            <Recipients recipients={recipients} single={single} blocked={blocked} />

            <div className="grid gap-1.5">
              <div className="flex items-center justify-between">
                <Label>Email template</Label>
                <Link href="/email-templates" className="text-xs text-muted-foreground underline">Manage templates</Link>
              </div>
              {preview.templates.length ? (
                <NativeSelect className="w-full" value={templateId} onChange={(v) => applyTemplate(preview.templates.find((t) => String(t.id) === v))}
                  options={preview.templates.map((t) => ({ value: t.id, label: t.name + (t.attachment_name ? "  📎" : "") }))} />
              ) : (
                <p className="text-sm text-muted-foreground">No templates yet: write the email below, or create templates on the Email Templates page.</p>
              )}
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="de-subject">Subject</Label>
              <Input id="de-subject" value={subject} onChange={(e) => { setSubject(e.target.value); setConfirming(false); }} />
            </div>
            <div className="grid gap-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="de-body">Message</Label>
                <Button type="button" size="xs" variant="ghost" onClick={() => setShowPreview((v) => !v)}>
                  {showPreview ? <><Pencil /> Edit</> : <><Eye /> Preview{sample?.name ? ` for ${sample.name}` : ""}</>}
                </Button>
              </div>
              {showPreview ? (
                <div className="max-h-96 overflow-y-auto rounded-md border bg-white px-4 py-3 text-[#222]">
                  <p className="mb-3 border-b pb-2 text-sm"><b>{fill(subject)}</b></p>
                  <FormattedText text={fill(body)} />
                  {withSignature && <div className="mt-4"><FormattedText text={preview.signature.as_sent} logoUrl={logoUrl} /></div>}
                  <p className="mt-3 border-t pt-2 text-[11px] text-neutral-500">Regulatory footer and unsubscribe line</p>
                </div>
              ) : (
                <Textarea id="de-body" rows={12} className="max-h-80 min-h-48" value={body} onChange={(e) => { setBody(e.target.value); setConfirming(false); }} />
              )}
              <p className="text-xs text-muted-foreground">
                Filled in for each distributor: {preview.placeholders.map((p) => <code key={p} className="mr-1 rounded bg-muted px-1">{`{{${p}}}`}</code>)}
                {FORMAT_HINT} The regulatory footer and an unsubscribe line are added to every email.
              </p>
            </div>

            <div className="grid gap-1.5">
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-2 text-sm font-medium">
                  <Checkbox checked={withSignature} onCheckedChange={(v) => { setWithSignature(!!v); setConfirming(false); }} />
                  Add my signature
                </label>
                <Link href="/email-templates" className="text-xs text-muted-foreground underline">Edit signature</Link>
              </div>
              {withSignature && (
                <div className="rounded-md border bg-white px-4 py-3 text-[#222]">
                  <FormattedText text={preview.signature.as_sent} logoUrl={logoUrl} />
                </div>
              )}
            </div>

            <div className="grid gap-1.5">
              <Label>Attachment</Label>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                {attachmentName ? (
                  <span className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1">
                    <Paperclip className="size-3.5" />{attachmentName}
                    {mode === "upload" && <span className="text-xs text-muted-foreground">(this email{saveToTemplate ? " and the template" : " only"})</span>}
                  </span>
                ) : <span className="text-muted-foreground">No attachment</span>}
                <Button type="button" size="sm" variant="outline" onClick={() => fileInput.current?.click()}>
                  {attachmentName ? "Change…" : "Attach file…"}
                </Button>
                {attachmentName && (
                  <Button type="button" size="sm" variant="ghost" onClick={() => { setMode("none"); setFile(null); setConfirming(false); }}>
                    <X /> Remove
                  </Button>
                )}
                {mode !== "template" && tpl?.attachment_name && (
                  <Button type="button" size="sm" variant="ghost" onClick={() => { setMode("template"); setFile(null); setConfirming(false); }}>
                    Use the template&apos;s ({tpl.attachment_name})
                  </Button>
                )}
                <input ref={fileInput} type="file" className="hidden" onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (!f) return;
                  if (f.size > 15 * 1024 * 1024) return toast.error("Attachment must be under 15 MB");
                  setFile(f);
                  setMode("upload");
                  setConfirming(false);
                }} />
              </div>
            </div>

            {needApproval.length > 0 && (
              preview.can_approve ? (
                <label className="flex items-start gap-2 text-sm">
                  <Checkbox checked={approve} onCheckedChange={(v) => { setApprove(!!v); setConfirming(false); }} className="mt-0.5" />
                  <span>{single ? "This prospect is not yet approved for outreach. Approve it now" : `Approve the ${needApproval.length} selected prospects not yet approved for outreach`}
                    <span className="block text-xs text-muted-foreground">Recorded in the audit log as a review approval.</span></span>
                </label>
              ) : (
                <p className="text-sm text-status-warning">{needApproval.length} must be approved in the Verification Queue before they can be emailed.</p>
              )
            )}

            {preview.can_edit_templates && tpl && edited && (
              <label className="flex items-start gap-2 text-sm">
                <Checkbox checked={saveToTemplate} onCheckedChange={(v) => setSaveToTemplate(!!v)} className="mt-0.5" />
                <span>Also save these changes to the template &ldquo;{tpl.name}&rdquo;</span>
              </label>
            )}

            <p className="text-xs text-muted-foreground">
              Emails sent today: {preview.sent_today} of {preview.daily_limit}{ready.length > left && <span className="text-status-warning"> · only {left} more can go out today</span>}
              {ready.length > 1 && <> · {ready.length} emails take about {minutes} minute{minutes === 1 ? "" : "s"}</>}
            </p>
          </div>
        )}

        {problem && preview && <p className="flex items-center gap-1.5 text-sm text-status-warning"><AlertTriangle className="size-4 shrink-0" />{problem}</p>}

        <DialogFooter className="gap-2">
          {confirming ? (
            <>
              <span className="mr-auto self-center text-sm font-medium">Send this email to {ready.length} distributor{ready.length === 1 ? "" : "s"} now?</span>
              <Button variant="outline" disabled={!!busy} onClick={() => setConfirming(false)}>Back</Button>
              <Button disabled={!!busy} onClick={send}>{busy === "send" ? "Starting…" : "Yes, send"}</Button>
            </>
          ) : (
            <>
              <Button variant="ghost" className="mr-auto" disabled={!!busy || !!testProblem} onClick={sendTest}
                title="Sends this email, as the first distributor would get it, to your own address only">
                <Mail /> {busy === "test" ? "Sending test…" : "Send test to me"}
              </Button>
              <Button variant="outline" disabled={!!busy} onClick={onClose}>Cancel</Button>
              <Button disabled={!!busy || !!problem} onClick={() => setConfirming(true)}>
                <Send /> {single ? "Send" : `Send to ${ready.length}`}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Recipients({ recipients, single, blocked }: { recipients: Recipient[]; single: boolean; blocked: (r: Recipient) => boolean }) {
  if (single) {
    const r = recipients[0];
    if (!r) return null;
    return (
      <div className="rounded-lg border px-3 py-2 text-sm">
        <span className="text-muted-foreground">To </span><b>{r.contact_name ?? r.name}</b>
        {r.contact_name && r.name && r.contact_name !== r.name && <span className="text-muted-foreground"> ({r.name})</span>}
        {r.email ? <span className="text-muted-foreground"> &lt;{r.email}&gt;</span> : null}
        {r.problem && <span className="block text-status-warning">{r.problem}</span>}
      </div>
    );
  }
  const ok = recipients.filter((r) => !blocked(r)).length;
  return (
    <details className="rounded-lg border px-3 py-2 text-sm">
      <summary className="cursor-pointer"><b>{ok}</b> of {recipients.length} will receive it{ok < recipients.length && <span className="text-status-warning"> · {recipients.length - ok} can&apos;t be emailed yet</span>} (show list)</summary>
      <ul className="mt-2 max-h-40 space-y-0.5 overflow-y-auto">
        {recipients.map((r) => (
          <li key={r.id} className="flex gap-2">
            <span className="truncate">{r.name ?? `#${r.id}`}</span>
            <span className="ml-auto shrink-0 text-muted-foreground">{r.problem ?? (r.needs_approval && blocked(r) ? "Not yet approved" : r.email)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
