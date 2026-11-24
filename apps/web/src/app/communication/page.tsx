"use client";

import Link from "next/link";
import { NavBar } from "@/components/NavBar";
import { PageHeader } from "@/components/ui";

// One tile per communication type. Rebalance is the first; more will be added here as they're
// defined — each just needs a label, description, and a destination route.
const COMMUNICATION_OPTIONS = [
  {
    label: "Rebalance",
    description: "Portfolio rebalance notifications — the existing Communication Control Center.",
    href: "/overview",
  },
  {
    label: "Day 2 Rebalance",
    description: "\"New additions\" nudge for not-yet-invested subscribers — new stock cards and portfolio report each time.",
    href: "/communications/new?type=Day%202%20Rebalance&portfolioCode=MAKE_IN_INDIA",
  },
];

export default function CommunicationTypesPage() {
  return (
    <div>
      <NavBar />
      <main className="page-shell max-w-2xl">
        <PageHeader title="What would you like to do?" description="Pick a communication type to get started." />

        <div className="flex flex-col gap-3">
          {COMMUNICATION_OPTIONS.map((option) => (
            <Link
              key={option.href}
              href={option.href}
              className="card block px-5 py-4 transition-colors hover:border-ink-300"
            >
              <p className="text-[15px] font-semibold text-ink-950">{option.label}</p>
              <p className="mt-1 text-sm text-ink-500">{option.description}</p>
            </Link>
          ))}
        </div>
      </main>
    </div>
  );
}
