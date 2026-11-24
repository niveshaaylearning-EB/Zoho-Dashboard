"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { api } from "@/lib/apiClient";
import { NavBar } from "@/components/NavBar";
import { PageHeader } from "@/components/ui";
import type { ExpoEvent } from "@/lib/expoTypes";

// The Expo section's navigation (blueprint §12 / build prompt "NAVIGATION").
const NAV = [
  { href: "/expo", label: "Executive Dashboard" },
  { href: "/expo/radar", label: "AI Event Radar" },
  { href: "/expo/events", label: "Event Explorer" },
  { href: "/expo/calendar", label: "Calendar" },
  { href: "/expo/opportunities", label: "Opportunity Center" },
  { href: "/expo/distributor", label: "Distributor Opportunities" },
  { href: "/expo/aif", label: "AIF Opportunities" },
  { href: "/expo/pipeline", label: "Event Pipeline" },
  { href: "/expo/runs", label: "Sources & Search Runs" },
  { href: "/expo/settings", label: "Settings" },
];

export function ExpoShell({ title, description, actions, children }: { title: string; description?: string; actions?: ReactNode; children: ReactNode }) {
  const pathname = usePathname();
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    api.get<{ unread: number }>("/api/expo/notifications").then((d) => setUnread(d.unread)).catch(() => {});
  }, [pathname]);
  return (
    <div>
      <NavBar />
      <div className="mx-auto flex max-w-7xl gap-8 px-8 py-8">
        <aside className="hidden w-52 shrink-0 lg:block">
          <p className="heading-serif mb-4 px-2 text-3xl text-accent-500">Expo</p>
          <nav className="flex flex-col gap-0.5">
            {NAV.map((n) => {
              const active = n.href === "/expo" ? pathname === "/expo" : pathname === n.href || pathname?.startsWith(`${n.href}/`);
              return (
                <Link
                  key={n.href}
                  href={n.href}
                  className={`flex items-center justify-between border-l-2 px-2.5 py-1.5 font-display text-[14px] transition-colors ${active ? "border-terra-500 bg-sand-soft text-ink-950" : "border-transparent text-ink-600 hover:border-terra-500/40 hover:text-terra-500"}`}
                >
                  {n.label}
                  {n.href === "/expo/radar" && unread > 0 && (
                    <span className="rounded-full bg-terra-500 px-1.5 text-[10px] font-semibold text-on-terra">{unread}</span>
                  )}
                </Link>
              );
            })}
          </nav>
        </aside>
        <main className="min-w-0 flex-1">
          {/* Small screens: the section menu as a compact select. */}
          <select className="field-input mb-4 lg:hidden" value={NAV.find((n) => n.href === pathname)?.href ?? ""} onChange={(e) => (window.location.href = e.target.value)}>
            {NAV.map((n) => (
              <option key={n.href} value={n.href}>
                {n.label}
              </option>
            ))}
          </select>
          <PageHeader title={title} description={description} actions={actions} />
          {children}
        </main>
      </div>
    </div>
  );
}

// ---------- formatting ----------
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function fmtDate(d: string | null | undefined): string {
  if (!d) return "—";
  const [y, m, day] = d.slice(0, 10).split("-").map(Number);
  return `${day} ${MONTHS[m - 1]} ${y}`;
}
export function fmtRange(start: string | null, end: string | null, fallback?: string | null): string {
  if (!start) return fallback ? `“${fallback}”` : "Date not confirmed";
  if (!end || end === start) return fmtDate(start);
  const [y1, m1, d1] = start.split("-").map(Number);
  const [y2, m2, d2] = end.split("-").map(Number);
  if (y1 === y2 && m1 === m2) return `${d1}–${d2} ${MONTHS[m1 - 1]} ${y1}`;
  return `${fmtDate(start)} – ${fmtDate(end)}`;
}
export const inr = (n: number | null | undefined) => (n == null ? "—" : `₹${Math.round(n).toLocaleString("en-IN")}`);
/** A quoted price in its own currency (₹ only when it is rupees). */
export function money(n: number | null | undefined, currency: string | null | undefined): string {
  if (n == null) return "—";
  const c = (currency || "INR").toUpperCase();
  return c === "INR" ? inr(n) : `${c} ${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}
/** Recommended products, without the "Needs Research" flag (it isn't a product). */
export const realProducts = (list: string[] | undefined) => (list ?? []).filter((p) => !/needs research/i.test(p));
export const fmtWhen = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");

export const PIPELINE_LABELS: Record<string, string> = {
  DISCOVERED: "Discovered",
  ANALYZED: "Analyzed",
  SHORTLISTED: "Shortlisted",
  ORGANIZER_CONTACTED: "Organizer contacted",
  PROPOSAL_RECEIVED: "Proposal received",
  APPROVED: "Approved",
  BOOKED: "Booked",
  ATTENDED: "Attended",
  FOLLOW_UP: "Follow-up",
  REJECTED: "Rejected",
  NOT_RELEVANT: "Not relevant",
  CANCELLED: "Cancelled",
  POSTPONED: "Postponed",
  ARCHIVED: "Archived",
};
export const CATEGORY_LABELS: Record<string, string> = {
  fintech: "Fintech",
  investment: "Investment",
  retail_investor: "Retail investor",
  financial_distribution: "Financial distribution",
  wealth_management: "Wealth management",
  aif: "AIF",
  alternative_investments: "Alternatives",
  business_networking: "Business networking",
  other: "Other",
};

// ---------- badges ----------
const VERIFICATION: Record<string, { label: string; cls: string }> = {
  DATE_CONFIRMED: { label: "Date confirmed", cls: "bg-olive-100 text-olive-600" },
  VERIFIED: { label: "Verified", cls: "bg-olive-100 text-olive-600" },
  PARTIALLY_VERIFIED: { label: "Partially verified", cls: "bg-gold-100 text-gold-600" },
  UNVERIFIED: { label: "Unverified", cls: "bg-ink-100 text-ink-500" },
  CANCELLED: { label: "Cancelled", cls: "bg-red-50 text-red-600" },
  POSTPONED: { label: "Postponed", cls: "bg-red-50 text-red-600" },
};
export function VerificationBadge({ status }: { status: string }) {
  const v = VERIFICATION[status] ?? { label: status, cls: "bg-ink-100 text-ink-500" };
  return <span className={`inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium ${v.cls}`}>{v.label}</span>;
}

export function priorityTone(score: number | null | undefined): string {
  if (score == null) return "text-ink-300";
  if (score >= 85) return "text-olive-600";
  if (score >= 70) return "text-navy-500";
  if (score >= 55) return "text-gold-600";
  if (score >= 40) return "text-ink-500";
  return "text-ink-300";
}
export function ScoreCell({ score, label }: { score: number | null | undefined; label?: string }) {
  return (
    <span className={`font-semibold tabular-nums ${priorityTone(score)}`} title={label}>
      {score ?? "—"}
    </span>
  );
}
export function PriorityPill({ priority }: { priority: string | null }) {
  if (!priority) return <span className="text-xs text-ink-300">Not scored</span>;
  const cls: Record<string, string> = {
    EXCELLENT: "bg-olive-100 text-olive-600",
    HIGH: "bg-navy-100 text-navy-500",
    MODERATE: "bg-gold-100 text-gold-600",
    LOW: "bg-ink-100 text-ink-500",
    POOR: "bg-ink-50 text-ink-400",
  };
  return <span className={`inline-block rounded px-1.5 py-0.5 text-[11px] font-semibold ${cls[priority] ?? ""}`}>{priority.charAt(0) + priority.slice(1).toLowerCase()}</span>;
}

// ---------- event table (Explorer, Opportunities, Dashboard) ----------
export function EventTable({ events, emphasis }: { events: ExpoEvent[]; emphasis?: "equity" | "aif" | "distribution" }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-[13px]">
        <thead>
          <tr className="border-b border-ink-150 text-[11px] uppercase tracking-wider text-ink-400">
            <th className="py-2 pr-3 font-medium">Event</th>
            <th className="py-2 pr-3 font-medium">When / where</th>
            <th className="py-2 pr-3 font-medium">Verification</th>
            <th className="py-2 pr-2 text-right font-medium">Overall</th>
            <th className={`py-2 pr-2 text-right font-medium ${emphasis === "equity" ? "text-ink-900" : ""}`}>Equity</th>
            <th className={`py-2 pr-2 text-right font-medium ${emphasis === "aif" ? "text-ink-900" : ""}`}>AIF</th>
            <th className={`py-2 pr-3 text-right font-medium ${emphasis === "distribution" ? "text-ink-900" : ""}`}>Distr.</th>
            <th className="py-2 pr-3 font-medium">Recommendation</th>
            <th className="py-2 font-medium">Status</th>
          </tr>
        </thead>
        <tbody>
          {events.map((e) => (
            <tr key={e.id} className="border-b border-ink-100 align-top last:border-0 hover:bg-cream-50">
              <td className="max-w-[260px] py-2.5 pr-3">
                <Link href={`/expo/events/${e.id}`} className="font-medium text-ink-950 hover:underline">
                  {e.name}
                </Link>
                <p className="mt-0.5 truncate text-xs text-ink-400">{e.organizer ?? "Organizer unknown"}</p>
                {e.possibleDuplicateOf && <p className="mt-0.5 text-xs text-gold-600">Possible duplicate — review</p>}
              </td>
              <td className="whitespace-nowrap py-2.5 pr-3 text-ink-700">
                {fmtRange(e.startDate, e.endDate, e.dateTextOriginal)}
                <p className="text-xs text-ink-400">{e.city ?? "City unknown"}</p>
              </td>
              <td className="py-2.5 pr-3">
                <VerificationBadge status={e.verificationStatus} />
              </td>
              <td className="py-2.5 pr-2 text-right">
                <ScoreCell score={e.overallScore} />
              </td>
              <td className="py-2.5 pr-2 text-right">
                <ScoreCell score={e.scores?.equity?.score} />
              </td>
              <td className="py-2.5 pr-2 text-right">
                <ScoreCell score={e.scores?.aif?.score} />
              </td>
              <td className="py-2.5 pr-3 text-right">
                <ScoreCell score={e.scores?.distribution?.score} />
              </td>
              <td className="max-w-[220px] py-2.5 pr-3 text-xs text-ink-600">
                {e.recommendation ? (
                  <>
                    <span className="font-medium text-ink-800">{e.recommendation.verdict}</span> · {realProducts(e.recommendation.products).join(", ") || "No clear product yet"}
                    {e.recommendation.needsResearch && <span className="text-gold-600"> · needs research</span>}
                    <p className="text-ink-400">{e.recommendation.participation.join(", ")}</p>
                  </>
                ) : (
                  <span className="text-ink-300">Not scored yet</span>
                )}
              </td>
              <td className="whitespace-nowrap py-2.5 text-xs text-ink-600">{PIPELINE_LABELS[e.pipelineStatus] ?? e.pipelineStatus}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------- data loading ----------
export function useLoad<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let alive = true;
    api
      .get<T>(path)
      .then((d) => alive && (setData(d), setError(null)))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, tick, ...deps]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, reload };
}

export function RunningNotice({ running }: { running: string | null | undefined }) {
  if (!running) return null;
  return (
    <div className="mb-6 rounded-md border border-navy-100 bg-navy-100/40 px-3.5 py-2.5 text-sm text-navy-600">
      A search run is in progress — results appear here as it finishes.{" "}
      <Link href="/expo/runs" className="underline">
        See the run
      </Link>
    </div>
  );
}

// Figure tiles in the website's style: solid green with sand type ("strong" ones in deep green).
export function Kpi({ label, value, href, tone }: { label: string; value: number | string; href?: string; tone?: string }) {
  // Green by default; terracotta for what matters most; sand for what needs checking.
  const look = tone === "text-accent-500" ? "bg-terra-500 text-on-terra hover:bg-terra-600" : tone === "text-gold-600" ? "bg-sand text-on-sand hover:bg-gold-500" : "bg-block text-on-block hover:bg-block-hover";
  const cls = `block px-4 py-4 transition-colors ${look}`;
  const inner = (
    <>
      <p className="font-display text-[1.9rem] leading-none tracking-[-0.02em]">{value}</p>
      <p className="mt-2 text-[12.5px] leading-snug opacity-90">{label}</p>
    </>
  );
  return href ? (
    <Link href={href} className={cls}>
      {inner}
    </Link>
  ) : (
    <div className={cls}>{inner}</div>
  );
}
