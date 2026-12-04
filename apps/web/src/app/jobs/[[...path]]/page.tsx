"use client";

import { NavBar } from "@/components/NavBar";
import { api } from "@/lib/apiClient";
import type { AuthUser } from "@/lib/types";
import { useEffect, useState } from "react";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
const API_ORIGIN = new URL(API_URL).origin;

// Jobs — PRIVATE TO ONE PERSON. Its screens come through /jobs-app, which answers 404 to anyone but
// the Jobs owner (apps/api/src/config/jobsOwner.ts) on every request; this page shows the frame
// only when the server says this is the owner (user.jobs), and NavBar sends anyone else home.
// /jobs/<page> opens that page of Jobs (links in its alerts use this).
export default function JobsPage({ params }: { params: { path?: string[] } }) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<{ user: AuthUser }>("/api/auth/me")
      .then(({ user }) => {
        if (!user.jobs) return;
        const sub = (params.path ?? []).filter((p) => p && p !== "." && p !== "..").map(encodeURIComponent).join("/");
        const qs = new URLSearchParams(window.location.search);
        qs.set("theme", document.documentElement.classList.contains("dark") ? "dark" : "light");
        setSrc((s) => s ?? `${API_URL}/jobs-app${sub ? `/${sub}` : ""}?${qs.toString()}`);
      })
      .catch(() => {});
  }, [params.path]);

  // The frame reports a lapsed session; only messages from the API's own origin are believed.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== API_ORIGIN || e.data?.type !== "niveshaay-jobs-auth") return;
      window.location.href = `/login?next=${encodeURIComponent("/jobs")}`;
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return (
    <div className="flex h-screen flex-col">
      <NavBar />
      {src && <iframe title="Jobs" src={src} className="w-full flex-1 border-0 bg-surface" />}
    </div>
  );
}
