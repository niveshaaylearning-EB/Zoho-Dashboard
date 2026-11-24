"use client";

import { NavBar } from "@/components/NavBar";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

// The Email tracker dashboard, served by its engine through /api/email-tracker — which checks
// login and the Email tracker section on every request (the page, its data files, "Update now").
// Shown in a frame for now so the existing dashboard works unchanged; the engine only allows
// itself to be framed by this app's own origin.
export default function EmailTrackerPage() {
  return (
    <div className="flex h-screen flex-col">
      <NavBar />
      <iframe
        title="Email tracker"
        src={`${API_URL}/api/email-tracker/`}
        className="w-full flex-1 border-0 bg-white"
      />
    </div>
  );
}
