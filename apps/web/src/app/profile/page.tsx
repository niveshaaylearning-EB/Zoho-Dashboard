"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { Banner, Button, Field, PageHeader, Section } from "@/components/ui";
import type { AuthUser } from "@/lib/types";

const ROLE_LABELS: Record<string, string> = {
  ADMIN: "Admin — full access, approves who can sign in",
  CREATOR: "Creator — creates and edits communications",
  APPROVER: "Approver — approves, schedules and sends",
  VIEWER: "Viewer — reports only",
};

export default function ProfilePage() {
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [busy, setBusy] = useState<"name" | "code" | "phone" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function load() {
    const data = await api.get<{ user: AuthUser }>("/api/auth/me");
    setUser(data.user);
    setName(data.user.name);
    // A number the admin typed in is pre-filled, so confirming it is one click.
    if (data.user.whatsappPhone && !data.user.phoneVerified) setPhone((p) => p || data.user.whatsappPhone!);
  }

  useEffect(() => {
    load().catch(() => setError("Couldn't load your profile"));
  }, []);

  async function run(kind: "name" | "code" | "phone", action: () => Promise<void>) {
    setBusy(kind);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong");
    } finally {
      setBusy(null);
    }
  }

  const saveName = () =>
    run("name", async () => {
      await api.patch("/api/auth/me", { name });
      await load();
      setNotice("Name saved.");
    });

  const sendCode = () =>
    run("code", async () => {
      const data = await api.post<{ sentTo: string }>("/api/auth/me/phone/send-code", { phone });
      setCodeSentTo(data.sentTo);
      setCode("");
    });

  const savePhone = () =>
    run("phone", async () => {
      const wasRequiredStep = !user?.whatsappPhone || !user?.phoneVerified;
      await api.post("/api/auth/me/phone", { phone, code });
      // First-time number (the compulsory step right after signing in): done — carry on to the
      // home page. Changing an existing number stays here and confirms it instead.
      if (wasRequiredStep) {
        router.push("/");
        return;
      }
      setCodeSentTo(null);
      setPhone("");
      setCode("");
      await load();
      setNotice("WhatsApp number saved — login codes will be sent there too.");
    });

  const phoneMissing = user !== null && !user.whatsappPhone;
  // Added by the admin: the number is on file but hasn't been confirmed by its owner yet.
  const phoneUnconfirmed = user !== null && !!user.whatsappPhone && !user.phoneVerified;

  return (
    <div>
      <NavBar />
      <main className="page-shell max-w-md">
        <PageHeader title="Your profile" description="Your details and the WhatsApp number your login codes go to." />

        {phoneMissing && (
          <Banner>Add your WhatsApp number to continue — login codes are sent there as well as to your email.</Banner>
        )}
        {phoneUnconfirmed && (
          <Banner>
            Confirm your WhatsApp number to continue: send yourself a code below (or enter a different number). Until then, login codes only come by email.
          </Banner>
        )}
        {error && <Banner>{error}</Banner>}
        {notice && <Banner tone="success">{notice}</Banner>}

        {user && (
          <>
            <Section title="Details">
              <div className="flex flex-col gap-4">
                <Field label="Email">
                  <input value={user.email} disabled className="field-input" />
                </Field>
                <Field label="Role">
                  <input value={ROLE_LABELS[user.role] ?? user.role} disabled className="field-input" />
                </Field>
                <Field label="Full name">
                  <div className="flex gap-2">
                    <input value={name} onChange={(e) => setName(e.target.value)} className="field-input" />
                    <Button busy={busy === "name"} disabled={name.trim() === user.name || name.trim().length < 2} onClick={saveName}>
                      Save
                    </Button>
                  </div>
                </Field>
              </div>
            </Section>

            <Section title="WhatsApp number">
              <div className="flex flex-col gap-4">
                <p className="text-sm text-ink-600">
                  {user.whatsappPhone ? (
                    <>
                      Current number: <strong className="text-ink-900">{user.whatsappPhone}</strong>
                      {!user.phoneVerified && <span className="ml-1 text-gold-600">(not confirmed yet)</span>}
                    </>
                  ) : (
                    "No number on file yet."
                  )}
                </p>
                <Field label={user.whatsappPhone && user.phoneVerified ? "New number" : "Number"} hint="We'll send a code on WhatsApp to confirm it.">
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
                    />
                    <Button className="shrink-0 whitespace-nowrap" busy={busy === "code"} disabled={!phone} onClick={sendCode}>
                      {codeSentTo ? "Resend" : "Send code"}
                    </Button>
                  </div>
                </Field>
                {codeSentTo && (
                  <Field label="WhatsApp code" hint={`Sent to ${codeSentTo}.`}>
                    <div className="flex gap-2">
                      <input
                        inputMode="numeric"
                        maxLength={6}
                        value={code}
                        onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                        className="field-input tracking-[0.3em]"
                      />
                      <Button variant="primary" busy={busy === "phone"} disabled={code.length !== 6} onClick={savePhone}>
                        Save number
                      </Button>
                    </div>
                  </Field>
                )}
              </div>
            </Section>
          </>
        )}
      </main>
    </div>
  );
}
