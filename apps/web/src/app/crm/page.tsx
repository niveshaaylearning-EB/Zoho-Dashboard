"use client";

import { NavBar } from "@/components/NavBar";
import { useTheme } from "@/components/ThemeToggle";
import { useEffect, useState } from "react";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
const API_ORIGIN = new URL(API_URL).origin;

// The CRM section: its screens, served through /crm-app — which checks login and the CRM section on
// every request (pages, files and data alike). Shown in a frame so the CRM works as it did on its
// own; only this app may frame it.
export default function CrmPage() {
  // The frame starts in the current theme; later switches are sent to it by the toggle.
  const theme = useTheme();
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    setSrc((s) => s ?? `${API_URL}/crm-app/?theme=${document.documentElement.classList.contains("dark") ? "dark" : "light"}`);
  }, [theme]);

  // The frame reports a lapsed session (401) or a removed CRM section (403); only messages from the
  // API's own origin are believed.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== API_ORIGIN || e.data?.type !== "niveshaay-crm-auth") return;
      window.location.href = e.data.status === 401 ? `/login?next=${encodeURIComponent("/crm")}` : "/";
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return (
    <div className="flex h-screen flex-col">
      <NavBar />
      <iframe title="CRM" src={src ?? undefined} className="w-full flex-1 border-0 bg-surface" />
    </div>
  );
}
