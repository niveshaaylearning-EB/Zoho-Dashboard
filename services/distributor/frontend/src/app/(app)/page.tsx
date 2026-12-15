"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { HBarChart, TargetMeters } from "@/components/app/bar-list";
import { PageHeader, Stat } from "@/components/app/bits";
import { api } from "@/lib/api";
import { AccessRequests } from "@/components/app/access-requests";
import { EMBEDDED } from "@/lib/api";
import { hasRole, useCurrentUser } from "@/components/app/shell";
import { BulkEmailCard } from "@/components/app/bulk-email-card";

type Overview = {
  total_prospects: number;
  target: number;
  progress_pct: number;
  arn_verified: number;
  contact_verified: number;
  with_public_email: number;
  with_public_phone: number;
  high_priority: number;
  duplicates_pending: number;
  duplicates_merged: number;
  pending_verification: number;
  unassigned_city: number;
  active_jobs: number;
  by_city: { city_id: number; city: string; target: number; count: number; arn_verified: number }[];
  by_category: { category: string; count: number }[];
  by_priority: { priority: string; count: number }[];
  by_arn_status: { status: string; count: number }[];
  by_contact_status: { status: string; count: number }[];
  by_source: { source: string; count: number }[];
};

const SOURCE_LABELS: Record<string, string> = {
  amfi_directory_import: "AMFI directory import",
  licensed_arn_feed: "Licensed ARN feed",
  google_places: "Google Places",
  search_api: "Search API",
  company_website: "Company websites",
  linkedin_manual_import: "LinkedIn (manual)",
  manual_entry: "Manual entry",
  csv_import: "CSV import",
  amc_disclosure_list: "AMC disclosure lists",
};

export default function OverviewPage() {
  const user = useCurrentUser();
  const [d, setD] = useState<Overview | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api<Overview>("/dashboard/overview").then(setD).catch((e) => setErr(e.message));
  }, []);

  if (err) return <p className="text-status-critical">{err}</p>;
  if (!d) return <p className="text-sm text-muted-foreground">Loading…</p>;

  const n = (v: number) => v.toLocaleString("en-IN");
  return (
    <>
      <PageHeader
        title="Overview"
        description="Unique prospects discovered so far against the metro targets. Counts reflect stored records only — nothing here is projected or simulated."
      />

      {user?.role === "admin" && !EMBEDDED && <AccessRequests compact />}

      {hasRole(user, "manager", "rm") && <BulkEmailCard />}

      <Card className="mb-4">
        <CardContent className="pt-1">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <div className="text-xs font-medium text-muted-foreground">Unique prospects discovered</div>
              <div className="text-3xl font-semibold tabular-nums">
                {n(d.total_prospects)} <span className="text-base font-normal text-muted-foreground">of {n(d.target)} target</span>
              </div>
            </div>
            <div className="text-sm text-muted-foreground">
              {d.progress_pct}% of target · {d.active_jobs} active job{d.active_jobs === 1 ? "" : "s"}
            </div>
          </div>
          <Progress value={Math.min(100, d.progress_pct)} className="mt-3" aria-label="Progress to target" />
          <p className="mt-2 text-xs text-muted-foreground">
            The target counts unique qualified prospects, not automatically verified records. Verification status is tracked separately below.
          </p>
        </CardContent>
      </Card>

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
        <Stat label="ARN verified (active)" value={n(d.arn_verified)} />
        <Stat label="Contact verified" value={n(d.contact_verified)} sub="Publicly listed or better" />
        <Stat label="Public email" value={n(d.with_public_email)} />
        <Stat label="Public phone" value={n(d.with_public_phone)} />
        <Stat label="High priority" value={n(d.high_priority)} sub="Score 80–100" />
        <Link href="/verification" className="contents">
          <Stat label="Pending verification" value={n(d.pending_verification)} className="hover:border-ring" />
        </Link>
        <Link href="/duplicates" className="contents">
          <Stat label="Duplicates to review" value={n(d.duplicates_pending)} sub={`${n(d.duplicates_merged)} merged`} className="hover:border-ring" />
        </Link>
        <Stat label="Rest of India" value={n(d.unassigned_city)} sub="Outside the 8 metros" />
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Prospects by metro</CardTitle>
            <CardDescription>Discovered vs target per metro, with ARN-verified count.</CardDescription>
          </CardHeader>
          <CardContent>
            <TargetMeters rows={d.by_city.map((c) => ({ label: c.city, value: c.count, target: c.target, verified: c.arn_verified }))} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Prospects by distributor category</CardTitle>
            <CardDescription>Primary category per prospect.</CardDescription>
          </CardHeader>
          <CardContent>
            <HBarChart data={d.by_category.map((c) => ({ label: c.category, value: c.count }))} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>ARN verification status</CardTitle>
            <CardDescription>Checked only against official or licensed sources.</CardDescription>
          </CardHeader>
          <CardContent>
            <HBarChart data={d.by_arn_status.map((c) => ({ label: c.status, value: c.count }))} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Business contact verification</CardTitle>
            <CardDescription>Best status across each prospect&apos;s phone and email.</CardDescription>
          </CardHeader>
          <CardContent>
            <HBarChart data={d.by_contact_status.map((c) => ({ label: c.status, value: c.count }))} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Discovery by source</CardTitle>
            <CardDescription>Source that first identified each prospect.</CardDescription>
          </CardHeader>
          <CardContent>
            {d.by_source.length ? (
              <HBarChart data={d.by_source.map((s) => ({ label: SOURCE_LABELS[s.source] ?? s.source, value: s.count }))} />
            ) : (
              <p className="text-sm text-muted-foreground">No sources yet.</p>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Lead priority</CardTitle>
            <CardDescription>From the 100-point score (overrides applied).</CardDescription>
          </CardHeader>
          <CardContent>
            <HBarChart data={d.by_priority.map((p) => ({ label: p.priority, value: p.count }))} />
          </CardContent>
        </Card>
      </div>
    </>
  );
}
