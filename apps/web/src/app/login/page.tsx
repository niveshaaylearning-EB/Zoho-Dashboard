"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/apiClient";
import { Banner, Button, Field } from "@/components/ui";

// Remembered on this browser so the email never has to be typed twice (per-viewer convenience).
const REMEMBERED_EMAIL_KEY = "niveshaay.loginEmail";

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

export default function LoginPage() {
  const [mode, setMode] = useState<"signin" | "request">("signin");

  return (
    <div className="flex min-h-screen items-center justify-center bg-cream-50 px-4">
      <div className="w-full max-w-[380px] space-y-5 rounded-lg border border-ink-150 bg-white p-8 shadow-subtle">
        <div className="flex items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-accent-500 text-xs font-semibold text-white">
            N
          </span>
          <div>
            <p className="heading-display text-base text-ink-950">Niveshaay</p>
            <p className="text-xs text-ink-400">Communication Control Center</p>
          </div>
        </div>

        {mode === "signin" ? <SignIn onRequestAccess={() => setMode("request")} /> : <RequestAccess onBack={() => setMode("signin")} />}
      </div>
    </div>
  );
}

function SignIn({ onRequestAccess }: { onRequestAccess: () => void }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sentVia, setSentVia] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(REMEMBERED_EMAIL_KEY);
      if (saved) setEmail(saved);
    } catch {
      // Storage unavailable (private window etc.) — just type it.
    }
  }, []);

  async function requestCode(e?: React.FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const data = await api.post<{ sentVia: string[] }>("/api/auth/login/request-code", { email });
      setSentVia(data.sentVia);
      setCode("");
    } catch (err) {
      setError(errorMessage(err, "Couldn't send a login code"));
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post("/api/auth/login/verify", { email, code });
      try {
        localStorage.setItem(REMEMBERED_EMAIL_KEY, email.trim().toLowerCase());
      } catch {
        // Not remembered — harmless.
      }
      router.push("/");
    } catch (err) {
      setError(errorMessage(err, "Sign-in failed"));
    } finally {
      setBusy(false);
    }
  }

  if (!sentVia) {
    return (
      <form onSubmit={requestCode} className="space-y-4">
        <Field label="Work email">
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@niveshaay.com"
            className="field-input"
            autoComplete="email"
            required
          />
        </Field>
        {error && <Banner>{error}</Banner>}
        <Button type="submit" variant="primary" size="md" busy={busy} className="w-full">
          Send login code
        </Button>
        <p className="text-center text-xs text-ink-400">
          New here?{" "}
          <button type="button" onClick={onRequestAccess} className="font-medium text-accent-600 hover:underline">
            Request access
          </button>
        </p>
      </form>
    );
  }

  return (
    <form onSubmit={verify} className="space-y-4">
      <p className="text-sm text-ink-600">
        We sent a 6-digit code to <strong className="text-ink-900">{email}</strong> by {sentVia.join(" and ")}.
      </p>
      <Field label="Login code">
        <input
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          className="field-input tracking-[0.3em]"
          autoFocus
          required
        />
      </Field>
      {error && <Banner>{error}</Banner>}
      <Button type="submit" variant="primary" size="md" busy={busy} disabled={code.length !== 6} className="w-full">
        Sign in
      </Button>
      <div className="flex justify-between text-xs">
        <button type="button" onClick={() => { setSentVia(null); setError(null); }} className="text-ink-500 hover:text-ink-900">
          Use a different email
        </button>
        <button type="button" onClick={() => requestCode()} disabled={busy} className="text-ink-500 hover:text-ink-900">
          Resend code
        </button>
      </div>
    </form>
  );
}

function RequestAccess({ onBack }: { onBack: () => void }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [phoneCode, setPhoneCode] = useState("");
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"code" | "submit" | null>(null);

  async function sendPhoneCode() {
    setBusy("code");
    setError(null);
    try {
      const data = await api.post<{ sentTo: string }>("/api/auth/request-access/send-phone-code", { email, phone });
      setCodeSentTo(data.sentTo);
    } catch (err) {
      setError(errorMessage(err, "Couldn't send the WhatsApp code"));
    } finally {
      setBusy(null);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy("submit");
    setError(null);
    try {
      await api.post("/api/auth/request-access", { name, email, phone, phoneCode });
      setDone(true);
    } catch (err) {
      setError(errorMessage(err, "Couldn't submit your request"));
    } finally {
      setBusy(null);
    }
  }

  if (done) {
    return (
      <div className="space-y-4">
        <Banner tone="success">Request sent. You'll get an email once it's approved — then just sign in with your email.</Banner>
        <Button variant="secondary" size="md" onClick={onBack} className="w-full">
          Back to sign in
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <p className="text-sm font-medium text-ink-900">Request access</p>
      <Field label="Full name">
        <input value={name} onChange={(e) => setName(e.target.value)} className="field-input" autoComplete="name" required />
      </Field>
      <Field label="Work email" hint="Must be an @niveshaay.com address.">
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@niveshaay.com"
          className="field-input"
          autoComplete="email"
          required
        />
      </Field>
      <Field label="WhatsApp number" hint="Login codes are sent here too. We'll send a code to confirm it.">
        <div className="flex gap-2">
          <input
            type="tel"
            value={phone}
            onChange={(e) => {
              setPhone(e.target.value);
              setCodeSentTo(null);
            }}
            placeholder="98765 43210"
            className="field-input"
            autoComplete="tel"
            required
          />
          <Button type="button" className="shrink-0 whitespace-nowrap" busy={busy === "code"} disabled={!email || !phone} onClick={sendPhoneCode}>
            {codeSentTo ? "Resend" : "Send code"}
          </Button>
        </div>
      </Field>
      {codeSentTo && (
        <Field label="WhatsApp code" hint={`Sent to ${codeSentTo} on WhatsApp.`}>
          <input
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={phoneCode}
            onChange={(e) => setPhoneCode(e.target.value.replace(/\D/g, ""))}
            className="field-input tracking-[0.3em]"
            required
          />
        </Field>
      )}
      {error && <Banner>{error}</Banner>}
      <Button
        type="submit"
        variant="primary"
        size="md"
        busy={busy === "submit"}
        disabled={!codeSentTo || phoneCode.length !== 6 || !name}
        className="w-full"
      >
        Submit request
      </Button>
      <p className="text-center text-xs text-ink-400">
        Already approved?{" "}
        <button type="button" onClick={onBack} className="font-medium text-accent-600 hover:underline">
          Sign in
        </button>
      </p>
    </form>
  );
}
