"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { EMBEDDED, setSession, type User } from "@/lib/api";

class LoginError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new LoginError(res.status, typeof data.detail === "string" ? data.detail : "Request failed");
  return data as T;
}

type Step = "identifier" | "code" | "request" | "requested";
const DOMAIN = "niveshaay.com";

export default function LoginPage() {
  // Embedded in the Niveshaay app there is no separate Distributor login — go to the app's.
  if (EMBEDDED) return <EmbeddedRedirect />;
  return <StandaloneLogin />;
}

function EmbeddedRedirect() {
  useEffect(() => {
    (window.top ?? window).location.href = `${process.env.NEXT_PUBLIC_MAIN_APP_URL ?? ""}/login`;
  }, []);
  return null;
}

function StandaloneLogin() {
  const router = useRouter();
  const [step, setStep] = useState<Step>("identifier");
  const [identifier, setIdentifier] = useState("");
  const [code, setCode] = useState("");
  const [sentTo, setSentTo] = useState<string[]>([]);
  const [cooldown, setCooldown] = useState(0);
  const [canRequest, setCanRequest] = useState(false);
  const [req, setReq] = useState({ email: "", full_name: "", note: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  function go(s: Step) {
    setError(null);
    setCanRequest(false);
    setStep(s);
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setCanRequest(false);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed");
      // An unknown @niveshaay.com email may ask the admin for access.
      if (err instanceof LoginError && err.status === 404 && identifier.includes("@")) setCanRequest(true);
    } finally {
      setBusy(false);
    }
  }

  function signedIn(data: { access_token: string; user: User }) {
    setSession(data.access_token, data.user);
    router.replace("/"); // the app asks for a WhatsApp number first if none is verified yet
  }

  const sendCode = () => run(async () => {
    const r = await post<{ sent_to: string[] }>("/auth/otp/request", { identifier });
    setSentTo(r.sent_to);
    setCode("");
    setStep("code");
    setCooldown(30);
  });
  const verifyCode = () => run(async () => signedIn(await post("/auth/otp/verify", { identifier, code })));
  const requestAccess = () => run(async () => {
    await post("/auth/access-request", req);
    setStep("requested");
  });

  const description: Record<Step, string> = {
    identifier: "Sign in with your Niveshaay email or your verified WhatsApp number.",
    code: `We sent a 6-digit code to your ${sentTo.join(" and ")}.`,
    request: `New here? Ask the admin for access with your @${DOMAIN} email.`,
    requested: "Request sent.",
  };

  return (
    <div className="grid min-h-screen place-items-center bg-muted/40 px-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>Niveshaay Distributor Intelligence</CardTitle>
          <CardDescription>{description[step]}</CardDescription>
        </CardHeader>
        <CardContent>
          {step === "identifier" && (
            <form onSubmit={(e) => { e.preventDefault(); sendCode(); }} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="identifier">Email or WhatsApp number</Label>
                <Input id="identifier" autoComplete="username" placeholder={`you@${DOMAIN} or +91 98200 12345`}
                  value={identifier} onChange={(e) => setIdentifier(e.target.value)} required autoFocus />
              </div>
              {error && <p className="text-sm text-status-critical">{error}</p>}
              {canRequest && (
                <Button type="button" variant="outline" className="w-full"
                  onClick={() => { setReq({ ...req, email: identifier.trim() }); go("request"); }}>Request access</Button>
              )}
              <Button type="submit" className="w-full" disabled={busy}>{busy ? "Sending code…" : "Send sign-in code"}</Button>
              <div className="text-center text-xs">
                <button type="button" className="text-muted-foreground hover:text-foreground"
                  onClick={() => { setReq({ ...req, email: identifier.includes("@") ? identifier.trim() : "" }); go("request"); }}>New user? Request access</button>
              </div>
            </form>
          )}

          {step === "code" && (
            <form onSubmit={(e) => { e.preventDefault(); verifyCode(); }} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="code">Sign-in code</Label>
                <Input id="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="6-digit code"
                  value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required autoFocus />
              </div>
              {error && <p className="text-sm text-status-critical">{error}</p>}
              <Button type="submit" className="w-full" disabled={busy || code.length !== 6}>{busy ? "Signing in…" : "Sign in"}</Button>
              <div className="flex justify-between text-xs">
                <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => go("identifier")}>Change email / number</button>
                <button type="button" className="text-muted-foreground hover:text-foreground disabled:opacity-50" disabled={busy || cooldown > 0} onClick={sendCode}>
                  {cooldown > 0 ? `Resend in ${cooldown}s` : "Resend code"}
                </button>
              </div>
            </form>
          )}

          {step === "request" && (
            <form onSubmit={(e) => { e.preventDefault(); requestAccess(); }} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="req-name">Full name</Label>
                <Input id="req-name" autoComplete="name" value={req.full_name} onChange={(e) => setReq({ ...req, full_name: e.target.value })} required autoFocus />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="req-email">Work email (@{DOMAIN})</Label>
                <Input id="req-email" type="email" autoComplete="email" placeholder={`you@${DOMAIN}`} value={req.email}
                  onChange={(e) => setReq({ ...req, email: e.target.value })} required />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="req-note">Role / reason (optional)</Label>
                <Textarea id="req-note" rows={2} placeholder="e.g. RM, Pune team" value={req.note} onChange={(e) => setReq({ ...req, note: e.target.value })} />
              </div>
              {error && <p className="text-sm text-status-critical">{error}</p>}
              <Button type="submit" className="w-full" disabled={busy}>{busy ? "Sending…" : "Send request to admin"}</Button>
              <button type="button" className="w-full text-center text-xs text-muted-foreground hover:text-foreground" onClick={() => go("identifier")}>
                Back to sign in
              </button>
            </form>
          )}

          {step === "requested" && (
            <div className="space-y-4 text-sm">
              <p>Your request has gone to the admin. You&apos;ll get an email once it&apos;s approved; then sign in with <b>{req.email}</b> and add your WhatsApp number.</p>
              <Button variant="outline" className="w-full" onClick={() => { setIdentifier(req.email); go("identifier"); }}>Back to sign in</Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
