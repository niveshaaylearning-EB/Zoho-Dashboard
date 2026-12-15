"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Download, Paperclip, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Empty, NativeSelect, PageHeader, Stat, StatusBadge, fmtDate } from "@/components/app/bits";
import { hasRole, useCurrentUser } from "@/components/app/shell";
import { api, download, qs } from "@/lib/api";

type Entry = {
  id: number; created_at: string | null; organization_id: number; organization: string | null; recipient: string | null;
  subject: string | null; status: string; sent_by: string | null; from: string | null; template: string | null;
  attachment: string | null; error: string | null; batch: string | null;
};
type Summary = { sent_today: number; sent_total: number; failed_total: number; distributors_reached: number };
type Log = { items: Entry[]; total: number; page: number; page_size: number; summary: Summary };

const PAGE_SIZE = 50;

/** The record of every email sent with Email distributor (from the Overview card or the ✉ button). */
export default function SentEmailsPage() {
  const user = useCurrentUser();
  const allowed = hasRole(user, "manager", "rm");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const [log, setLog] = useState<Log | null>(null);
  const filters = { q: q.trim() || undefined, status: status || undefined, date_from: from || undefined, date_to: to || undefined };
  const key = JSON.stringify(filters);

  const load = useCallback(() => {
    api<Log>(`/comm/direct-email/log${qs({ ...JSON.parse(key), page, page_size: PAGE_SIZE })}`).then(setLog).catch((e) => toast.error(e.message));
  }, [key, page]);
  useEffect(() => {
    if (!allowed) return;
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load, allowed]);

  if (!allowed) return <Empty>Only admins, managers and RMs can see the emails sent to distributors.</Empty>;
  const pages = log ? Math.max(1, Math.ceil(log.total / PAGE_SIZE)) : 1;
  const n = (v: number) => v.toLocaleString("en-IN");
  const reset = <T,>(fn: (v: T) => void) => (v: T) => { fn(v); setPage(1); };

  return (
    <>
      <PageHeader
        title="Sent Emails"
        description="Every email sent to distributors with Email distributor (the Overview card, or ✉ in the Prospect Database): when, to whom, which template and attachment, and who sent it. Copies are also in the sender's Outlook Sent Items."
        actions={
          <Button variant="outline" onClick={() => download(`/comm/direct-email/log.csv${qs(filters)}`, "sent-emails.csv").catch((e) => toast.error(e.message))}>
            <Download /> Download CSV
          </Button>
        }
      />

      {log && (
        <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Sent today" value={n(log.summary.sent_today)} />
          <Stat label="Sent in all" value={n(log.summary.sent_total)} />
          <Stat label="Distributors reached" value={n(log.summary.distributors_reached)} />
          <Stat label="Failed" value={n(log.summary.failed_total)} sub="Not delivered; can be sent again" />
        </div>
      )}

      <Card>
        <CardContent className="grid gap-3 pt-1">
          <div className="flex flex-wrap items-end gap-2">
            <div className="grid gap-1">
              <Label htmlFor="se-q" className="text-xs">Distributor, email or subject</Label>
              <Input id="se-q" className="w-64" value={q} onChange={(e) => reset(setQ)(e.target.value)} placeholder="Search…" />
            </div>
            <NativeSelect value={status} onChange={reset(setStatus)} placeholder="All statuses"
              options={[{ value: "sent", label: "Sent" }, { value: "failed", label: "Failed" }, { value: "queued", label: "Waiting to send" }]} />
            <div className="grid gap-1">
              <Label htmlFor="se-from" className="text-xs">From date</Label>
              <Input id="se-from" type="date" className="w-40" value={from} onChange={(e) => reset(setFrom)(e.target.value)} />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="se-to" className="text-xs">To date</Label>
              <Input id="se-to" type="date" className="w-40" value={to} onChange={(e) => reset(setTo)(e.target.value)} />
            </div>
            {(q || status || from || to) && (
              <Button variant="ghost" size="sm" onClick={() => { setQ(""); setStatus(""); setFrom(""); setTo(""); setPage(1); }}>Clear</Button>
            )}
            <Button variant="ghost" size="sm" className="ml-auto" onClick={load}><RefreshCw /> Refresh</Button>
          </div>

          {!log ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : log.items.length === 0 ? (
            <Empty>No emails{q || status || from || to ? " match these filters" : " sent yet"}.</Empty>
          ) : (
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-sm">
                <thead className="bg-muted text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">Date</th><th className="px-3 py-2">Distributor</th><th className="px-3 py-2">Subject</th>
                    <th className="px-3 py-2">Template</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Sent by</th>
                  </tr>
                </thead>
                <tbody>
                  {log.items.map((e) => (
                    <tr key={e.id} className="border-t align-top">
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums">{fmtDate(e.created_at, true)}</td>
                      <td className="px-3 py-2">
                        <Link href={`/prospects/${e.organization_id}`} className="font-medium hover:underline">{e.organization ?? `#${e.organization_id}`}</Link>
                        <span className="block text-xs text-muted-foreground">{e.recipient}</span>
                      </td>
                      <td className="max-w-md px-3 py-2">
                        {e.subject}
                        {e.attachment && <span className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground"><Paperclip className="size-3" />{e.attachment}</span>}
                      </td>
                      <td className="px-3 py-2">{e.template ?? <span className="text-muted-foreground">—</span>}</td>
                      <td className="px-3 py-2">
                        <StatusBadge status={e.status} />
                        {e.error && <span className="mt-0.5 block max-w-56 text-xs text-status-warning">{e.error}</span>}
                      </td>
                      <td className="px-3 py-2 text-xs text-muted-foreground">{e.sent_by ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {log && log.total > PAGE_SIZE && (
            <div className="flex items-center justify-end gap-2 text-sm">
              <span className="text-muted-foreground">{n(log.total)} emails · page {page} of {pages}</span>
              <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft /></Button>
              <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}><ChevronRight /></Button>
            </div>
          )}
        </CardContent>
      </Card>
    </>
  );
}
