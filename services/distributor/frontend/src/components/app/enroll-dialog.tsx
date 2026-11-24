"use client";

import { useEffect, useState } from "react";
import { History, Mail, MessageCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, fmtDate } from "@/components/app/bits";
import { hasRole, useCurrentUser } from "@/components/app/shell";
import { api, qs } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { CommLastReceived, CommPreview, CommTrack } from "@/lib/types";

export function stepWhen(track: Pick<CommTrack, "kind">, delay: number) {
  if (track.kind === "recurring") return "Every cycle";
  return delay === 0 ? "Immediately" : `Day ${delay}`;
}

/** Enrol one or more prospects into a Send Communication track. */
export function EnrollDialog({ open, onClose, orgIds, orgName, tracks, initialTrackId, onDone }: {
  open: boolean;
  onClose: () => void;
  orgIds: number[];
  orgName?: string;
  tracks: CommTrack[];
  initialTrackId?: number;
  onDone?: () => void;
}) {
  const user = useCurrentUser();
  const canApprove = hasRole(user, "manager", "compliance");
  const [trackId, setTrackId] = useState("");
  const [preview, setPreview] = useState<CommPreview | null>(null);
  const [approve, setApprove] = useState(false);
  const [optIn, setOptIn] = useState(false);
  const [optInSource, setOptInSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [repeats, setRepeats] = useState<(CommLastReceived & { organization_id: number; name: string | null })[]>([]);
  const single = orgIds.length === 1;
  const firstId = orgIds[0];
  const track = tracks.find((t) => String(t.id) === trackId);
  const hasWhatsApp = !!track?.steps.some((s) => s.is_active && s.channel === "whatsapp");

  useEffect(() => {
    if (!open) return;
    setTrackId(initialTrackId ? String(initialTrackId) : "");
    setApprove(false);
    setOptIn(false);
    setOptInSource("");
  }, [open, initialTrackId]);

  useEffect(() => {
    setPreview(null);
    if (!open || !single || !trackId) return;
    api<CommPreview>(`/comm/preview${qs({ track_id: trackId, organization_id: firstId })}`).then(setPreview).catch((e) => toast.error(e.message));
  }, [open, single, trackId, firstId]);

  const idsKey = orgIds.join(",");
  useEffect(() => {
    setRepeats([]);
    if (!open || single || !trackId || !idsKey) return;
    api<typeof repeats>("/comm/last-received", { method: "POST", json: { track_id: Number(trackId), organization_ids: idsKey.split(",").map(Number) } })
      .then(setRepeats).catch(() => setRepeats([]));
  }, [open, single, trackId, idsKey]);

  const needsApproval = single ? preview != null && preview.review_status !== "Approved" : true;
  const needsOptIn = hasWhatsApp && (single ? preview != null && !preview.recipients.whatsapp_opt_in : true);

  async function submit() {
    if (!trackId) return toast.error("Choose a communication");
    if (optIn && optInSource.trim().length < 3) return toast.error("Say how the distributor agreed to WhatsApp messages");
    setBusy(true);
    try {
      const r = await api<{ enrolled: number; errors: Record<string, string> }>("/comm/enroll", {
        method: "POST",
        json: { organization_ids: orgIds, track_id: Number(trackId), approve, whatsapp_opt_in_source: optIn ? optInSource.trim() : null },
      });
      const errs = Object.values(r.errors);
      if (r.enrolled) toast.success(`${r.enrolled} added to ${track?.name}; due messages are being sent`);
      if (errs.length) {
        const counts = errs.reduce<Record<string, number>>((m, e) => ({ ...m, [e]: (m[e] ?? 0) + 1 }), {});
        toast.error(Object.entries(counts).slice(0, 3).map(([e, n]) => (single ? e : `${n}× ${e}`)).join("\n"));
      }
      if (r.enrolled) {
        onClose();
        onDone?.();
      }
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Send communication</DialogTitle>
          <DialogDescription>{single ? orgName : `${orgIds.length} selected prospects`}</DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
          <Label>Communication</Label>
          <NativeSelect className="w-full" value={trackId} onChange={setTrackId} placeholder="Choose…"
            options={tracks.filter((t) => t.is_active).map((t) => ({ value: t.id, label: t.name }))} />
          {track?.description && <p className="text-sm text-muted-foreground">{track.description}</p>}

          {single && preview?.last_received && (
            <RepeatFlag>
              {orgName ?? "This distributor"} already received <b>{preview.track}</b>, last on <b>{fmtDate(preview.last_received.at, true)}</b>
              {" "}by {preview.last_received.channel === "email" ? "email" : "WhatsApp"} to {preview.last_received.recipient}
              {preview.last_received.subject && <> (&ldquo;{preview.last_received.subject}&rdquo;)</>}.
            </RepeatFlag>
          )}
          {!single && repeats.length > 0 && (
            <RepeatFlag>
              {repeats.length} of {orgIds.length} already received <b>{track?.name}</b>:
              <ul className="mt-1 max-h-28 overflow-y-auto">
                {repeats.map((r) => (
                  <li key={r.organization_id}>{r.name}: last on {fmtDate(r.at, true)} ({r.channel === "email" ? "email" : "WhatsApp"})</li>
                ))}
              </ul>
            </RepeatFlag>
          )}

          {single && preview && (
            <div className="grid gap-2">
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                <span><Mail className="mr-1 inline size-3.5" />{preview.recipients.email ?? <span className="text-muted-foreground">no email</span>}</span>
                <span><MessageCircle className="mr-1 inline size-3.5" />{preview.recipients.mobile ?? <span className="text-muted-foreground">no mobile</span>}
                  {preview.recipients.mobile && !preview.recipients.whatsapp_opt_in && <span className="text-muted-foreground"> · no WhatsApp opt-in</span>}</span>
              </div>
              <div className="max-h-72 space-y-2 overflow-y-auto rounded-lg border p-2">
                {preview.steps.map((s) => (
                  <details key={s.id} className="rounded-md bg-muted/40 px-2 py-1.5 text-sm">
                    <summary className="flex cursor-pointer items-center gap-2">
                      {s.channel === "email" ? <Mail className="size-3.5" /> : <MessageCircle className="size-3.5" />}
                      <span className="w-24 shrink-0 text-xs text-muted-foreground">{stepWhen({ kind: preview.kind as CommTrack["kind"] }, s.delay_days)}</span>
                      <span className="truncate">{s.channel === "email" ? s.subject : `WhatsApp template: ${s.wa_template_name ?? "—"}`}</span>
                      <span className={cn("ml-auto shrink-0 text-xs", s.outcome === "Will send" ? "text-status-good" : "text-status-warning")}>{s.outcome}</span>
                    </summary>
                    <p className="mt-2 whitespace-pre-wrap text-muted-foreground">{s.body}</p>
                  </details>
                ))}
              </div>
            </div>
          )}

          {needsApproval && (
            canApprove ? (
              <label className="flex items-start gap-2 text-sm">
                <Checkbox checked={approve} onCheckedChange={(v) => setApprove(!!v)} className="mt-0.5" />
                <span>{single ? "This prospect is not yet approved for outreach. Approve it now" : "Approve any selected prospects not yet approved for outreach"}
                  <span className="block text-xs text-muted-foreground">Recorded in the audit log as a review approval.</span></span>
              </label>
            ) : (
              <p className="text-sm text-status-warning">Prospects must be approved in the Verification Queue before outreach.</p>
            )
          )}

          {needsOptIn && (
            <div className="grid gap-2 rounded-lg border p-2">
              <label className="flex items-start gap-2 text-sm">
                <Checkbox checked={optIn} onCheckedChange={(v) => setOptIn(!!v)} className="mt-0.5" />
                <span>{single ? "This distributor has agreed" : "All selected distributors have agreed"} to receive WhatsApp messages from Niveshaay
                  <span className="block text-xs text-muted-foreground">WhatsApp only allows business messages to people who opted in. Without it, WhatsApp steps are skipped and email still goes out.</span></span>
              </label>
              {optIn && <Input placeholder="How? e.g. agreed on call with Rahul, 2 Nov 2026" value={optInSource} onChange={(e) => setOptInSource(e.target.value)} />}
            </div>
          )}
          {!single && <p className="text-xs text-muted-foreground">Sending to several prospects at once needs bulk-outreach approval in Settings &amp; Compliance.</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} disabled={busy || !trackId || (single && needsApproval && !approve)}>{busy ? "Starting…" : "Start sending"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RepeatFlag({ children }: { children: React.ReactNode }) {
  return (
    <div role="status" className="flex gap-2 rounded-lg border border-status-warning/30 bg-status-warning/10 p-2 text-sm">
      <History className="mt-0.5 size-4 shrink-0 text-status-warning" />
      <div>{children}</div>
    </div>
  );
}
