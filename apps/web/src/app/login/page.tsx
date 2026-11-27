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
      <div className="w-full max-w-[400px] space-y-6 border border-accent-500/25 bg-surface p-9">
        <div className="flex flex-col items-start gap-3">
          <span className="brand-logo h-12 text-accent-500" role="img" aria-label="Niveshaay" />
          <p className="heading-display text-2xl text-ink-950">
            <span className="brand-highlight">Control</span> Center
          </p>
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
  const [sentMessage, setSentMessage] = useState<string | null>(null);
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
      const data = await api.post<{ message: string }>("/api/auth/login/request-code", { email });
      setSentMessage(data.message);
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
      // Back to the page that sent you here (same-site paths only), else home.
      const next = new URLSearchParams(window.location.search).get("next");
      router.push(next && next.startsWith("/") && !next.startsWith("//") ? next : "/");
    } catch (err) {
      setError(errorMessage(err, "Sign-in failed"));
    } finally {
      setBusy(false);
    }
  }

  if (!sentMessage) {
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
        {sentMessage} <span className="text-ink-400">({email})</span>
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
        <button type="button" onClick={() => { setSentMessage(null); setError(null); }} className="text-ink-500 hover:text-ink-900">
          Use a different email
        </button>
        <button type="button" onClick={() => requestCode()} disabled={busy} className="text-ink-500 hover:text-ink-900">
          Resend code
        </button>
      </div>
    </form>
  );
}

// Request access, in order: full name + email → email code → WhatsApp number → WhatsApp code.
// The email is confirmed first, so nobody can ask for access in someone else's name.
function RequestAccess({ onBack }: { onBack: () => void }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [emailCodeSent, setEmailCodeSent] = useState(false);
  const [emailCode, setEmailCode] = useState("");
  const [emailProof, setEmailProof] = useState<string | null>(null);
  const [phone, setPhone] = useState("");
  const [phoneCode, setPhoneCode] = useState("");
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function step(key: string, fn: () => Promise<void>, fallback: string) {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err, fallback));
    } finally {
      setBusy(null);
    }
  }

  const sendEmailCode = () =>
    step(
      "email-code",
      async () => {
        await api.post("/api/auth/request-access/send-email-code", { email });
        setEmailCodeSent(true);
        setEmailCode("");
      },
      "Couldn't send the email code",
    );

  const confirmEmail = () =>
    step(
      "email-verify",
      async () => {
        const data = await api.post<{ emailProof: string }>("/api/auth/request-access/verify-email", { email, code: emailCode });
        setEmailProof(data.emailProof);
      },
      "Couldn't confirm your email",
    );

  const sendPhoneCode = () =>
    step(
      "phone-code",
      async () => {
        const data = await api.post<{ sentTo: string }>("/api/auth/request-access/send-phone-code", { emailProof, phone });
        setCodeSentTo(data.sentTo);
        setPhoneCode("");
      },
      "Couldn't send the WhatsApp code",
    );

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    step(
      "submit",
      async () => {
        await api.post("/api/auth/request-access", { name, emailProof, phone, phoneCode });
        setDone(true);
      },
      "Couldn't submit your request",
    );
  };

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

  const codeInput = (value: string, set: (v: string) => void) => (
    <input
      inputMode="numeric"
      autoComplete="one-time-code"
      maxLength={6}
      value={value}
      onChange={(e) => set(e.target.value.replace(/\D/g, ""))}
      className="field-input tracking-[0.3em]"
      autoFocus
    />
  );

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="flex items-baseline justify-between">
        <p className="text-sm font-medium text-ink-900">Request access</p>
        <p className="text-xs text-ink-400">Step {emailProof ? 2 : 1} of 2</p>
      </div>

      {/* Step 1: name + email, confirmed with an email code */}
      <Field label="Full name">
        <input value={name} onChange={(e) => setName(e.target.value)} className="field-input" autoComplete="name" disabled={!!emailProof} required />
      </Field>
      <Field label="Work email" hint={emailProof ? "Confirmed ✓" : "Must be an @niveshaay.com address. We'll email you a code to confirm it."}>
        <div className="flex gap-2">
          <input
            type="email"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              setEmailCodeSent(false);
            }}
            placeholder="you@niveshaay.com"
            className="field-input"
            autoComplete="email"
            disabled={!!emailProof}
            required
          />
          {!emailProof && (
            <Button type="button" className="shrink-0 whitespace-nowrap" busy={busy === "email-code"} disabled={name.trim().length < 2 || !email} onClick={sendEmailCode}>
              {emailCodeSent ? "Resend" : "Send code"}
            </Button>
          )}
        </div>
      </Field>
      {emailCodeSent && !emailProof && (
        <Field label="Email code" hint="Check your inbox for a 6-digit code.">
          <div className="flex gap-2">
            {codeInput(emailCode, setEmailCode)}
            <Button type="button" variant="primary" className="shrink-0" busy={busy === "email-verify"} disabled={emailCode.length !== 6} onClick={confirmEmail}>
              Confirm
            </Button>
          </div>
        </Field>
      )}

      {/* Step 2: WhatsApp number, confirmed with a WhatsApp code — only once the email is confirmed */}
      {emailProof && (
        <>
          <Field label="WhatsApp number" hint="Login codes are sent here too. Each person needs their own number.">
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
              <Button type="button" className="shrink-0 whitespace-nowrap" busy={busy === "phone-code"} disabled={!phone} onClick={sendPhoneCode}>
                {codeSentTo ? "Resend" : "Send code"}
              </Button>
            </div>
          </Field>
          {codeSentTo && (
            <Field label="WhatsApp code" hint={`Sent to ${codeSentTo} on WhatsApp.`}>
              {codeInput(phoneCode, setPhoneCode)}
            </Field>
          )}
        </>
      )}

      {error && <Banner>{error}</Banner>}
      {emailProof && (
        <Button type="submit" variant="primary" size="md" busy={busy === "submit"} disabled={!codeSentTo || phoneCode.length !== 6 || name.trim().length < 2} className="w-full">
          Submit request
        </Button>
      )}
      <p className="text-center text-xs text-ink-400">
        Already approved?{" "}
        <button type="button" onClick={onBack} className="font-medium text-accent-600 hover:underline">
          Sign in
        </button>
      </p>
    </form>
  );
}
