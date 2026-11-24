"use client";

import { NavBar } from "@/components/NavBar";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

// The Distributor section: its screens, served through /distributor-app — which checks login and
// the Distributor section on every request (pages, files and data alike). Shown in a frame so the
// existing Distributor works unchanged; only this app may frame it.
export default function DistributorPage() {
  return (
    <div className="flex h-screen flex-col">
      <NavBar />
      <iframe title="Distributor" src={`${API_URL}/distributor-app`} className="w-full flex-1 border-0 bg-white" />
    </div>
  );
}
