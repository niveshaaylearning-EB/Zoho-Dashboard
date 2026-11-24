"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Empty, NativeSelect, PageHeader, StatusBadge, fmtDate } from "@/components/app/bits";
import { useCurrentUser } from "@/components/app/shell";
import { api, qs } from "@/lib/api";
import type { Page, ProspectRow, UserRow } from "@/lib/types";

export default function PipelinePage() {
  const user = useCurrentUser();
  const [mine, setMine] = useState(user?.role === "rm");
  const [rm, setRm] = useState("");
  const [users, setUsers] = useState<UserRow[]>([]);
  const [summary, setSummary] = useState<{ status: string; count: number }[]>([]);
  const [status, setStatus] = useState("Ready for Outreach");
  const [rows, setRows] = useState<Page<ProspectRow> | null>(null);
  const [followups, setFollowups] = useState<ProspectRow[]>([]);

  const rmId = mine ? user?.id : rm ? Number(rm) : undefined;
  const load = useCallback(() => {
    api<{ status: string; count: number }[]>(`/pipeline/summary${qs({ rm_id: rmId })}`).then(setSummary);
    api<Page<ProspectRow>>(`/prospects${qs({ pipeline_status: status, rm_id: rmId, sort: "next_follow_up_at", page_size: 100 })}`).then(setRows).catch((e) => toast.error(e.message));
    api<ProspectRow[]>(`/pipeline/followups${qs({ mine })}`).then(setFollowups);
  }, [rmId, status, mine]);
  useEffect(() => { api<UserRow[]>("/users").then(setUsers); }, []);
  useEffect(load, [load]);

  return (
    <>
      <PageHeader
        title="Sales Pipeline"
        description="Move prospects through outreach stages from each prospect's Pipeline tab. Suppressed and unapproved records cannot enter outreach stages; bulk outreach needs compliance approval."
        actions={
          <>
            <label className="flex items-center gap-1.5 text-sm"><Checkbox checked={mine} onCheckedChange={(v) => setMine(!!v)} /> My prospects</label>
            {!mine && <NativeSelect value={rm} onChange={setRm} placeholder="All RMs" options={users.map((u) => ({ value: u.id, label: u.full_name }))} />}
          </>
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-6">
        {summary.map((s) => (
          <button key={s.status} onClick={() => setStatus(s.status)}
            className={`rounded-xl border p-3 text-left transition-colors hover:border-ring ${status === s.status ? "border-primary bg-muted" : "bg-card"}`}>
            <div className="text-xs text-muted-foreground">{s.status}</div>
            <div className="text-xl font-semibold tabular-nums">{s.count.toLocaleString("en-IN")}</div>
          </button>
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader><CardTitle>{status} ({rows?.total ?? 0})</CardTitle></CardHeader>
          <CardContent className="overflow-x-auto">
            {rows && !rows.items.length ? <Empty>No prospects in this stage.</Empty> : (
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-muted-foreground">
                  <tr>{["Prospect", "City", "Score", "RM", "Last contacted", "Next follow-up", "Remarks"].map((h) => <th key={h} className="px-2 py-1.5 font-medium">{h}</th>)}</tr>
                </thead>
                <tbody>
                  {rows?.items.map((r) => (
                    <tr key={r.id} className="border-t align-top">
                      <td className="px-2 py-1.5"><Link href={`/prospects/${r.id}`} className="font-medium hover:underline">{r.name}</Link><div><StatusBadge status={r.lead_priority} /></div></td>
                      <td className="px-2 py-1.5">{r.city}</td>
                      <td className="px-2 py-1.5 tabular-nums">{r.lead_score ?? "—"}</td>
                      <td className="px-2 py-1.5">{r.assigned_rm ?? "—"}</td>
                      <td className="px-2 py-1.5">{fmtDate(r.last_contacted_at)}</td>
                      <td className="px-2 py-1.5">{fmtDate(r.next_follow_up_at)}</td>
                      <td className="max-w-xs px-2 py-1.5 text-xs text-muted-foreground">{r.remarks}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Follow-ups</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            {!followups.length && <Empty>No follow-ups scheduled.</Empty>}
            {followups.map((r) => (
              <Link key={r.id} href={`/prospects/${r.id}`} className="block rounded-lg border p-2 hover:border-ring">
                <div className="flex justify-between gap-2">
                  <span className="font-medium">{r.name}</span>
                  <span className={r.overdue ? "text-status-critical" : "text-muted-foreground"}>{r.overdue && "Overdue · "}{fmtDate(r.next_follow_up_at)}</span>
                </div>
                <div className="text-xs text-muted-foreground">{r.pipeline_status} · {r.assigned_rm ?? "Unassigned"}</div>
              </Link>
            ))}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
