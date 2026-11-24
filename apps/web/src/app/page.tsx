"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { SECTIONS } from "@crm/shared";
import { api } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { EmptyState, PageHeader } from "@/components/ui";
import type { AuthUser } from "@/lib/types";

// Main home page — one card per section the signed-in user has been given (Access requests).
// Hiding a card is only for tidiness: each section's server routes refuse anyone without it.
const SECTION_HREF: Record<string, string> = {
  COMMUNICATION: "/communication",
  EMAIL_TRACKER: "/email-tracker",
  DISTRIBUTOR: "/distributor",
  EXPO: "/expo",
};

export default function HomePage() {
  const [allowed, setAllowed] = useState<string[] | null>(null);

  useEffect(() => {
    api
      .get<{ user: AuthUser }>("/api/auth/me")
      .then((d) => setAllowed(d.user.sections ?? []))
      .catch(() => setAllowed([]));
  }, []);

  const visible = SECTIONS.filter((s) => allowed?.includes(s.key));

  return (
    <div>
      <NavBar />
      <main className="page-shell max-w-4xl">
        <PageHeader title="Welcome" description="Pick an area to get started." />

        {allowed && visible.length === 0 ? (
          <EmptyState>You don't have access to any section yet. Ask the admin to add one for you.</EmptyState>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {visible.map((section) => (
              <Link
                key={section.key}
                href={SECTION_HREF[section.key]}
                className="card flex min-h-36 flex-col justify-between px-5 py-5 transition-colors hover:border-ink-300"
              >
                <p className="text-lg font-semibold text-ink-950">{section.label}</p>
                <p className="mt-3 text-sm text-ink-500">{section.description}</p>
              </Link>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
