"use client";

import { useState } from "react";
import { BadgeCheck, MessageCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader, fmtDate } from "@/components/app/bits";
import { useCurrentUser, useSetCurrentUser } from "@/components/app/shell";
import { WhatsAppForm } from "@/components/app/whatsapp-setup";

const ROLE_LABEL: Record<string, string> = { admin: "Admin", manager: "Manager", rm: "Relationship manager", compliance: "Compliance" };

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5 py-2.5 sm:grid-cols-[180px_1fr] sm:gap-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium">{children}</dd>
    </div>
  );
}

export default function ProfilePage() {
  const user = useCurrentUser();
  const setUser = useSetCurrentUser();
  const [changing, setChanging] = useState(false);
  if (!user) return null;

  return (
    <>
      <PageHeader title="My profile" description="Your account details and the WhatsApp number used for sign-in codes." />
      <div className="grid max-w-3xl gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Account</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="divide-y">
              <Row label="Name">{user.full_name}</Row>
              <Row label="Email">{user.email}</Row>
              <Row label="Role">{ROLE_LABEL[user.role] ?? user.role}</Row>
              <Row label="Last sign-in">{fmtDate(user.last_login_at, true)}</Row>
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><MessageCircle className="size-4" /> WhatsApp</CardTitle>
            <CardDescription>Sign-in codes come to this number and to your email. You can also sign in by typing this number.</CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="divide-y">
              <Row label="Number">
                <span className="inline-flex items-center gap-1.5">
                  {user.whatsapp_phone ?? "—"}
                  {user.whatsapp_verified_at && <BadgeCheck className="size-4 text-status-good" aria-label="Verified" />}
                </span>
              </Row>
              <Row label="Verified on">{fmtDate(user.whatsapp_verified_at, true)}</Row>
            </dl>
            <div className="mt-4">
              {changing ? (
                <div className="max-w-sm">
                  <p className="mb-3 text-sm text-muted-foreground">Your current number keeps working until the new one is confirmed.</p>
                  <WhatsAppForm
                    submitLabel="Confirm new number"
                    onCancel={() => setChanging(false)}
                    onDone={(u) => { setUser(u); setChanging(false); toast.success("WhatsApp number updated"); }}
                  />
                </div>
              ) : (
                <Button variant="outline" onClick={() => setChanging(true)}>Change WhatsApp number</Button>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
