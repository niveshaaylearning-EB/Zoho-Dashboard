"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, Paperclip, Plus, Save, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Empty, PageHeader, fmtDate } from "@/components/app/bits";
import { MailboxPanel, type EmailTemplate, type MailboxStatus } from "@/components/app/direct-email-dialog";
import { hasRole, useCurrentUser } from "@/components/app/shell";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

const PLACEHOLDERS = ["contact_name", "company", "city", "arn", "sender_name"];
type Draft = { id: number | null; name: string; subject: string; body: string };

export default function EmailTemplatesPage() {
  const user = useCurrentUser();
  const canEdit = hasRole(user, "manager");
  const canUse = hasRole(user, "manager", "rm");
  const [items, setItems] = useState<EmailTemplate[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [mailbox, setMailbox] = useState<(MailboxStatus & { address: string | null; can_connect: boolean }) | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const current = items?.find((t) => t.id === draft?.id);
  const dirty = !!draft && (!current ? true : draft.name !== current.name || draft.subject !== current.subject || draft.body !== current.body);

  const load = useCallback(async (selectId?: number | null) => {
    const list = await api<EmailTemplate[]>("/comm/email-templates");
    setItems(list);
    const pick = list.find((t) => t.id === selectId) ?? list[0];
    setDraft(pick ? { id: pick.id, name: pick.name, subject: pick.subject, body: pick.body } : null);
  }, []);
  useEffect(() => {
    load().catch((e) => toast.error(e.message));
  }, [load]);
  useEffect(() => {
    if (canUse) api<typeof mailbox>("/comm/direct-email/mailbox").then(setMailbox).catch(() => {});
  }, [canUse]);

  function open(t: EmailTemplate) {
    if (dirty && !confirm("Discard your unsaved changes?")) return;
    setDraft({ id: t.id, name: t.name, subject: t.subject, body: t.body });
  }

  function startNew(from?: EmailTemplate) {
    if (dirty && !confirm("Discard your unsaved changes?")) return;
    setDraft({ id: null, name: from ? `${from.name} (copy)` : "", subject: from?.subject ?? "", body: from?.body ?? "Dear {{contact_name}},\n\n\n\nRegards,\n{{sender_name}}\nNiveshaay Investment Advisors" });
  }

  async function save() {
    if (!draft) return;
    setBusy(true);
    try {
      const json = { name: draft.name, subject: draft.subject, body: draft.body };
      const t = await api<EmailTemplate>(draft.id ? `/comm/email-templates/${draft.id}` : "/comm/email-templates",
        { method: draft.id ? "PUT" : "POST", json });
      toast.success(draft.id ? "Template saved" : "Template created");
      await load(t.id);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!current || !confirm(`Delete the template "${current.name}"? This can't be undone.`)) return;
    setBusy(true);
    try {
      await api(`/comm/email-templates/${current.id}`, { method: "DELETE" });
      toast.success("Template deleted");
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function attach(file: File) {
    if (!current) return;
    if (file.size > 15 * 1024 * 1024) return toast.error("Attachment must be under 15 MB");
    const f = new FormData();
    f.set("file", file);
    setBusy(true);
    try {
      await api(`/comm/email-templates/${current.id}/attachment`, { method: "POST", body: f });
      toast.success(`Attached ${file.name}`);
      await load(current.id);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function detach() {
    if (!current) return;
    setBusy(true);
    try {
      await api(`/comm/email-templates/${current.id}/attachment`, { method: "DELETE" });
      await load(current.id);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Email Templates"
        description="Emails you send to distributors from the Prospect Database (the ✉ button on a row, or Email for selected rows). Pick a template there and edit it before sending if needed."
        actions={canEdit && <Button onClick={() => startNew()}><Plus /> New template</Button>}
      />

      {mailbox && (
        <div className="mb-4">
          <MailboxPanel address={mailbox.address} status={mailbox} canConnect={mailbox.can_connect}
            onChange={(s) => setMailbox((m) => (m ? { ...m, ...s } : m))} />
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[300px_1fr]">
        <Card className="h-fit">
          <CardHeader><CardTitle className="text-base">Templates</CardTitle></CardHeader>
          <CardContent className="grid gap-1 p-2">
            {items?.length === 0 && <Empty>No templates yet.</Empty>}
            {items?.map((t) => (
              <button key={t.id} onClick={() => open(t)}
                className={cn("rounded-lg px-3 py-2 text-left text-sm hover:bg-muted", draft?.id === t.id && "bg-muted font-medium")}>
                <span className="block truncate">{t.name}</span>
                <span className="flex items-center gap-1 truncate text-xs text-muted-foreground">
                  {t.attachment_name && <Paperclip className="size-3 shrink-0" />}{t.subject}
                </span>
              </button>
            ))}
            {draft && draft.id === null && <div className="rounded-lg bg-muted px-3 py-2 text-sm font-medium">{draft.name || "New template"}</div>}
          </CardContent>
        </Card>

        {draft ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">{draft.id ? current?.name : "New template"}</CardTitle>
              {current?.updated_at && <CardDescription>Last changed {fmtDate(current.updated_at, true)}</CardDescription>}
            </CardHeader>
            <CardContent className="grid gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="et-name">Template name</Label>
                <Input id="et-name" value={draft.name} disabled={!canEdit} placeholder="e.g. Partnership introduction"
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="et-subject">Subject</Label>
                <Input id="et-subject" value={draft.subject} disabled={!canEdit} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="et-body">Message</Label>
                <Textarea id="et-body" rows={14} className="min-h-64" value={draft.body} disabled={!canEdit}
                  onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
                <p className="text-xs text-muted-foreground">
                  Filled in for each distributor: {PLACEHOLDERS.map((p) => <code key={p} className="mr-1 rounded bg-muted px-1">{`{{${p}}}`}</code>)}
                  The regulatory footer and an unsubscribe line are added to every email.
                </p>
              </div>
              <div className="grid gap-1.5">
                <Label>Attachment</Label>
                {draft.id === null ? (
                  <p className="text-sm text-muted-foreground">Create the template first, then attach a file.</p>
                ) : (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    {current?.attachment_name
                      ? <span className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1"><Paperclip className="size-3.5" />{current.attachment_name}</span>
                      : <span className="text-muted-foreground">No attachment</span>}
                    {canEdit && (
                      <>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => fileInput.current?.click()}>
                          {current?.attachment_name ? "Change…" : "Attach file…"}
                        </Button>
                        {current?.attachment_name && <Button size="sm" variant="ghost" disabled={busy} onClick={detach}><X /> Remove</Button>}
                        <input ref={fileInput} type="file" className="hidden" onChange={(e) => {
                          const f = e.target.files?.[0];
                          e.target.value = "";
                          if (f) attach(f);
                        }} />
                      </>
                    )}
                  </div>
                )}
              </div>

              {canEdit ? (
                <div className="flex flex-wrap gap-2 pt-2">
                  <Button disabled={busy || !dirty || !draft.name.trim() || !draft.subject.trim() || !draft.body.trim()} onClick={save}>
                    <Save /> {draft.id ? "Save changes" : "Create template"}
                  </Button>
                  {draft.id === null && <Button variant="outline" disabled={busy} onClick={() => load()}>Cancel</Button>}
                  {current && <Button variant="outline" disabled={busy} onClick={() => startNew(current)}><Copy /> Duplicate</Button>}
                  {current && <Button variant="ghost" className="ml-auto text-destructive" disabled={busy} onClick={remove}><Trash2 /> Delete</Button>}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">Only admins and managers can change templates.</p>
              )}
            </CardContent>
          </Card>
        ) : items && (
          <Empty>{canEdit ? "Create your first template with New template." : "No templates yet."}</Empty>
        )}
      </div>
    </>
  );
}
