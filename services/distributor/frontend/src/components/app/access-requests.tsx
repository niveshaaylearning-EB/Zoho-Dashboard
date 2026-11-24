"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, NativeSelect, fmtDate } from "@/components/app/bits";
import { api } from "@/lib/api";
import type { Meta } from "@/lib/types";

type AccessReq = { id: number; email: string; full_name: string; note: string | null; status: string; role: string | null; created_at: string; decided_at: string | null };

/** Pending access requests with Approve / Decline. `compact` (dashboard) hides itself when nothing is pending. */
export function AccessRequests({ compact = false }: { compact?: boolean }) {
  const [items, setItems] = useState<AccessReq[] | null>(null);
  const [roles, setRoles] = useState<Record<number, string>>({});
  const [meta, setMeta] = useState<Meta | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const load = useCallback(() => api<AccessReq[]>("/admin/access-requests").then(setItems).catch((e) => toast.error(e.message)), []);
  useEffect(() => { load(); api<Meta>("/prospects/meta").then(setMeta).catch(() => {}); }, [load]);

  async function decide(r: AccessReq, action: "approve" | "reject") {
    setBusy(r.id);
    try {
      await api(`/admin/access-requests/${r.id}/${action}`, { method: "POST", json: action === "approve" ? { role: roles[r.id] ?? "viewer" } : undefined });
      toast.success(action === "approve" ? `${r.full_name} approved — they've been emailed to sign in` : `${r.full_name}'s request declined`);
      load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (compact && !items?.length) return null;

  return (
    <Card className={compact ? "mb-4 border-primary/40" : undefined}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {compact && <UserPlus className="size-4" />}
          Access requests
          {!!items?.length && <span className="rounded-full bg-primary px-2 py-0.5 text-xs text-primary-foreground">{items.length}</span>}
        </CardTitle>
        <CardDescription>
          {compact
            ? <>New users waiting for your approval. <Link href="/settings" className="underline">Manage users</Link></>
            : "New @niveshaay.com users ask for access from the sign-in page. Once approved they sign in with an email code and then verify their WhatsApp number."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!items?.length ? <Empty>No pending requests.</Empty> : (
          <div className="space-y-2">
            {items.map((r) => (
              <div key={r.id} className="flex flex-wrap items-center gap-3 rounded-lg border p-3 text-sm">
                <div className="min-w-48 flex-1">
                  <div className="font-medium">{r.full_name}</div>
                  <div className="text-xs text-muted-foreground">{r.email} · requested {fmtDate(r.created_at, true)}</div>
                  {r.note && <div className="mt-1 text-xs">{r.note}</div>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-muted-foreground">Role</span>
                  <NativeSelect value={roles[r.id] ?? "viewer"} onChange={(v) => setRoles({ ...roles, [r.id]: v })} options={meta?.roles ?? ["viewer"]} />
                  <Button size="sm" disabled={busy === r.id} onClick={() => decide(r, "approve")}>Approve</Button>
                  <Button size="sm" variant="outline" disabled={busy === r.id}
                    onClick={() => confirm(`Decline ${r.full_name}'s request?`) && decide(r, "reject")}>Decline</Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
