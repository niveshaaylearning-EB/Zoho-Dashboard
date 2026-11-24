"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Empty, ExternalLink, NativeSelect, PageHeader, StatusBadge } from "@/components/app/bits";
import { hasRole, useCurrentUser } from "@/components/app/shell";
import { api } from "@/lib/api";

type Brief = { id: number; prospect_code: string; name: string; city: string | null; website: string | null; arn_status: string; lead_score: number | null; source: string | null; contacts: string[]; address: string | null };
type Cand = { id: number; score: number; reasons: string[]; status: string; a: Brief; b: Brief };

export default function DuplicatesPage() {
  const user = useCurrentUser();
  const canAct = hasRole(user, "compliance", "manager");
  const [status, setStatus] = useState("pending");
  const [items, setItems] = useState<Cand[] | null>(null);

  const load = useCallback(() => {
    api<Cand[]>(`/duplicates?status=${status}`).then(setItems).catch((e) => toast.error(e.message));
  }, [status]);
  useEffect(load, [load]);

  async function merge(c: Cand, keep: number) {
    if (!confirm("Merge these records? Contacts, registrations, evidence and activity move to the kept record; the other becomes a tombstone.")) return;
    try {
      await api(`/duplicates/${c.id}/merge?keep_id=${keep}`, { method: "POST" });
      toast.success("Merged");
      load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  async function dismiss(c: Cand) {
    try {
      await api(`/duplicates/${c.id}/dismiss`, { method: "POST" });
      toast.success("Marked as not duplicates");
      load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <>
      <PageHeader
        title="Duplicate Review"
        description="Exact matches (ARN, Google place, domain, phone, email, name + city) are merged automatically at ingest. Fuzzy matches found by the Detect Duplicates job are listed here for a decision; nothing is merged without review."
        actions={<NativeSelect value={status} onChange={setStatus} options={[{ value: "pending", label: "Pending" }, { value: "merged", label: "Merged" }, { value: "dismissed", label: "Dismissed" }]} />}
      />
      {items && !items.length && <Empty>No {status} duplicate candidates. Run “Detect Duplicates” from Discovery Control.</Empty>}
      <div className="space-y-3">
        {items?.map((c) => (
          <div key={c.id} className="rounded-xl border bg-card p-3">
            <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium">Match score {c.score}</span>
              <span className="text-muted-foreground">· {c.reasons.join(" · ")}</span>
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              {[c.a, c.b].map((o) => (
                <div key={o.id} className="rounded-lg border p-3 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <Link href={`/prospects/${o.id}`} className="font-medium hover:underline">{o.name}</Link>
                    <span className="font-mono text-xs text-muted-foreground">{o.prospect_code}</span>
                  </div>
                  <div className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                    <div>{o.city ?? "No metro"} · source {o.source} · score {o.lead_score ?? "—"} · <StatusBadge status={o.arn_status} /></div>
                    <div><ExternalLink href={o.website} /></div>
                    <div>{o.address ?? "No address"}</div>
                    <div>{o.contacts.join(" · ") || "No contacts"}</div>
                  </div>
                  {canAct && status === "pending" && (
                    <Button size="sm" variant="outline" className="mt-2" onClick={() => merge(c, o.id)}>Keep this, merge other into it</Button>
                  )}
                </div>
              ))}
            </div>
            {canAct && status === "pending" && (
              <Button size="sm" variant="ghost" className="mt-2" onClick={() => dismiss(c)}>Not duplicates</Button>
            )}
          </div>
        ))}
      </div>
    </>
  );
}
