"use client";

import { useState } from "react";
import { api, ApiError } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { Banner, Button, Field, PageHeader, Section } from "@/components/ui";

export default function ProfilePage() {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  async function changePassword() {
    setError(null);
    setSuccess(false);
    if (newPassword !== confirmPassword) {
      setError("New password and confirmation don't match");
      return;
    }
    setBusy(true);
    try {
      await api.patch("/api/auth/me/password", { currentPassword, newPassword });
      setSuccess(true);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to change password");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <NavBar />
      <main className="page-shell max-w-md">
        <PageHeader title="Your account" description="Change your own login password." />

        {error && <Banner>{error}</Banner>}
        {success && <Banner tone="success">Password changed successfully.</Banner>}

        <Section title="Change password">
          <div className="flex flex-col gap-4">
            <Field label="Current password">
              <input
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="field-input"
              />
            </Field>
            <Field label="New password" hint="At least 8 characters.">
              <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className="field-input" />
            </Field>
            <Field label="Confirm new password">
              <input
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="field-input"
              />
            </Field>
            <div>
              <Button
                variant="primary"
                busy={busy}
                disabled={!currentPassword || !newPassword || !confirmPassword}
                onClick={changePassword}
              >
                Change password
              </Button>
            </div>
          </div>
        </Section>
      </main>
    </div>
  );
}
