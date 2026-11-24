"use client";

import { NavBar } from "@/components/NavBar";
import { useTheme } from "@/components/ThemeToggle";
import { useEffect, useState } from "react";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

// The Distributor section: its screens, served through /distributor-app — which checks login and
// the Distributor section on every request (pages, files and data alike). Shown in a frame so the
// existing Distributor works unchanged; only this app may frame it.
export default function DistributorPage() {
  // The frame starts in the current theme; later switches are sent to it by the toggle.
  const theme = useTheme();
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    setSrc((s) => s ?? `${API_URL}/distributor-app?theme=${document.documentElement.classList.contains("dark") ? "dark" : "light"}`);
  }, [theme]);
  return (
    <div className="flex h-screen flex-col">
      <NavBar />
      <iframe title="Distributor" src={src ?? undefined} className="w-full flex-1 border-0 bg-surface" />
    </div>
  );
}
