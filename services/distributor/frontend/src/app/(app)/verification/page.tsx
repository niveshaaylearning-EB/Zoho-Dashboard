"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Empty, ExternalLink, NativeSelect, PageHeader, StatusBadge } from "@/components/app/bits";
import { hasRole, useCurrentUser } from "@/components/app/shell";
import { api, qs } from "@/lib/api";
import type { City, Page, ProspectRow } from "@/lib/types";

const REASONS = [
  "ARN claimed",
  "ARN expired",
  "ARN suspended",
  "No usable business contact",
  "category not determined",
  "Single-source",
  "individual ARN holder",
  "Possible duplicate",
];

export default function VerificationPage() {
  const user = useCurrentUser();
  const canReview = hasRole(user, "compliance", "manager");
  const [cities, setCities] = useState<City[]>([]);
  const [cityId, setCityId] = useState("");
  const [reason, setReason] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page<ProspectRow> | null>(null);
  const [notes, setNotes] = useState<Record<number, string>>({});

  const load = useCallback(() => {
    api<Page<ProspectRow>>(`/verification/queue${qs({ city_id: cityId, reason, page, page_size: 50 })}`).then(setData).catch((e) => toast.error(e.message));
  }, [cityId, reason, page]);
  useEffect(() => { api<City[]>("/cities").then(setCities); }, []);
  useEffect(load, [load]);

  async function review(id: number, action: string) {
    try {
      await api(`/verification/${id}/review`, { method: "POST", json: { action, notes: notes[id] || null } });
      toast.success(`${action === "approve" ? "Approved" : action === "reject" ? "Rejected" : "Flagged"}`);
      load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <>
      <PageHeader
        title="Verification Queue"
        description="Records that need a human decision before outreach. Approve only after checking the evidence; correct details on the prospect page (ARN check, contact confirmation, category)."
      />
      <div className="mb-3 flex flex-wrap gap-2">
        <NativeSelect value={cityId} onChange={(v) => { setCityId(v); setPage(1); }} placeholder="All metros" options={cities.map((c) => ({ value: c.id, label: c.name }))} />
        <NativeSelect value={reason} onChange={(v) => { setReason(v); setPage(1); }} placeholder="Any reason" options={REASONS} />
        <span className="self-center text-sm text-muted-foreground">{data ? `${data.total.toLocaleString("en-IN")} in queue` : "Loading…"}</span>
      </div>
      {data && !data.items.length && <Empty>Queue is empty for this filter.</Empty>}
      <div className="space-y-2">
        {data?.items.map((r) => (
          <div key={r.id} className="rounded-xl border bg-card p-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs text-muted-foreground">{r.prospect_code}</span>
                  <Link href={`/prospects/${r.id}`} className="font-medium hover:underline">{r.name}</Link>
                  <StatusBadge status={r.review_status} />
                </div>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span>{r.city ?? "No metro"}</span>
                  <span>{r.category ?? "Unclassified"}</span>
                  <span>ARN {r.arn ?? "—"} <StatusBadge status={r.arn_status} /></span>
                  <span>Contact <StatusBadge status={r.contact_status} /></span>
                  <span>Score {r.lead_score ?? "—"}</span>
                  <span>Source {r.source_name} · <ExternalLink href={r.source_url}>evidence</ExternalLink></span>
                </div>
                <ul className="mt-2 list-inside list-disc text-sm text-status-warning">
                  {r.review_reasons?.map((x) => <li key={x}>{x}</li>)}
                </ul>
              </div>
              {canReview && (
                <div className="flex w-full flex-col gap-2 sm:w-80">
                  <Input placeholder="Review note (what you checked)" value={notes[r.id] ?? ""} onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} />
                  <div className="flex flex-wrap gap-1.5">
                    <Button size="sm" onClick={() => review(r.id, "approve")}>Approve</Button>
                    <Button size="sm" variant="outline" onClick={() => review(r.id, "flag")}>Flag</Button>
                    <Button size="sm" variant="destructive" onClick={() => review(r.id, "reject")}>Reject</Button>
                    <Link href={`/prospects/${r.id}`}><Button size="sm" variant="ghost">Correct…</Button></Link>
                  </div>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
      {data && data.total > 50 && (
        <div className="mt-3 flex justify-end gap-2">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <Button size="sm" variant="outline" disabled={page * 50 >= data.total} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      )}
    </>
  );
}
