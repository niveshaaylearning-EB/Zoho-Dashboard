"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/apiClient";
import { Banner, Button, Field } from "@/components/ui";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("admin@niveshaay.com");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      await api.post("/api/auth/login", { email, password });
      router.push("/overview");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Login failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-ink-50">
      <form onSubmit={onSubmit} className="w-full max-w-[340px] space-y-5 rounded-lg border border-ink-150 bg-white p-8 shadow-subtle">
        <div className="flex items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-ink-950 text-xs font-semibold text-white">
            N
          </span>
          <div>
            <p className="text-sm font-semibold text-ink-950">Niveshaay</p>
            <p className="text-xs text-ink-400">Communication Control Center</p>
          </div>
        </div>

        <div className="space-y-4">
          <Field label="Email">
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="field-input"
              required
            />
          </Field>
          <Field label="Password">
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="field-input"
              required
            />
          </Field>
        </div>

        {error && <Banner>{error}</Banner>}

        <Button type="submit" variant="primary" size="md" busy={loading} className="w-full">
          Sign in
        </Button>
      </form>
    </div>
  );
}
