"use client";

import { useState } from "react";
import { MessageCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, clearSession, type User } from "@/lib/api";

/** Enter a WhatsApp number, receive a code on it through DoubleTick, confirm it. */
export function WhatsAppForm({ onDone, submitLabel = "Confirm number", onCancel }: {
  onDone: (u: User) => void;
  submitLabel?: string;
  onCancel?: () => void;
}) {
  const [phone, setPhone] = useState("");
  const [sentTo, setSentTo] = useState<{ phone: string; masked: string } | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  const send = () => run(async () => {
    setSentTo(await api<{ phone: string; masked: string }>("/auth/whatsapp/start", { method: "POST", json: { phone } }));
    setCode("");
  });
  const verify = () => run(async () => {
    onDone(await api<User>("/auth/whatsapp/verify", { method: "POST", json: { phone: sentTo?.phone, code } }));
  });

  return !sentTo ? (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <div className="space-y-1.5">
        <Label htmlFor="wa-phone">WhatsApp number</Label>
        <Input id="wa-phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="+91 98200 12345"
          value={phone} onChange={(e) => setPhone(e.target.value)} required autoFocus />
      </div>
      {error && <p className="text-sm text-status-critical">{error}</p>}
      <div className="flex gap-2">
        {onCancel && <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>}
        <Button type="submit" className="flex-1" disabled={busy || !phone.trim()}>{busy ? "Sending…" : "Send code on WhatsApp"}</Button>
      </div>
    </form>
  ) : (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); verify(); }}>
      <div className="space-y-1.5">
        <Label htmlFor="wa-code">Code sent on WhatsApp to {sentTo.masked}</Label>
        <Input id="wa-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="6-digit code"
          value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required autoFocus />
      </div>
      {error && <p className="text-sm text-status-critical">{error}</p>}
      <Button type="submit" className="w-full" disabled={busy || code.length !== 6}>{busy ? "Checking…" : submitLabel}</Button>
      <div className="flex justify-between text-xs">
        <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => { setSentTo(null); setError(null); }}>Change number</button>
        <button type="button" className="text-muted-foreground hover:text-foreground disabled:opacity-50" disabled={busy} onClick={send}>Resend code</button>
      </div>
    </form>
  );
}

/** Full-screen step shown after sign-in until the user has a verified WhatsApp number. Asked only once. */
export function WhatsAppSetup({ user, onDone }: { user: User | null; onDone: (u: User) => void }) {
  return (
    <div className="grid min-h-screen place-items-center bg-muted/40 px-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><MessageCircle className="size-5" /> Add your WhatsApp number</CardTitle>
          <CardDescription>
            {user ? `Hi ${user.full_name.split(" ")[0]}, ` : ""}a verified WhatsApp number is required to use the dashboard.
            Sign-in codes will also come to it. You only need to do this once.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <WhatsAppForm onDone={onDone} />
          <button type="button" className="mt-4 w-full text-center text-xs text-muted-foreground hover:text-foreground"
            onClick={() => { clearSession(); window.location.href = "/login"; }}>
            Sign out
          </button>
        </CardContent>
      </Card>
    </div>
  );
}
