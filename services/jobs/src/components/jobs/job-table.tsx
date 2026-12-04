import Link from "next/link";
import { ExternalLink, SearchX } from "lucide-react";
import type { JobListRow } from "@/lib/queries";
import { ago, expText, freshness, placeLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ModeBadge, SalaryText, ScoreBadge, StatusPill } from "./badges";
import { SaveButton } from "./save-button";

export function JobTable({ rows, emptyTitle, emptyHint }: { rows: JobListRow[]; emptyTitle?: string; emptyHint?: React.ReactNode }) {
  if (!rows.length) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed py-14 text-center">
        <SearchX className="size-8 text-muted-foreground" />
        <p className="font-medium">{emptyTitle ?? "No jobs match these filters"}</p>
        <div className="max-w-md text-sm text-muted-foreground">{emptyHint ?? "Try widening the filters, or run a scan to discover new jobs."}</div>
      </div>
    );
  }
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-sm">
        <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-2 font-medium">Match</th>
            <th className="px-3 py-2 font-medium">Role</th>
            <th className="hidden px-3 py-2 font-medium md:table-cell">Location</th>
            <th className="px-3 py-2 font-medium">Salary (CTC)</th>
            <th className="hidden px-3 py-2 font-medium lg:table-cell">Experience</th>
            <th className="hidden px-3 py-2 font-medium xl:table-cell">Source</th>
            <th className="hidden px-3 py-2 font-medium sm:table-cell">Posted</th>
            <th className="w-16 px-2 py-2" />
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((r) => {
            const fresh = freshness(r.postedAt, r.discoveredAt);
            return (
              <tr key={r.id} className={cn("group hover:bg-muted/40", (r.status !== "open" || r.userStatus === "rejected") && "opacity-60")}>
                <td className="px-3 py-2.5 align-top">
                  <ScoreBadge score={r.score} method={r.method} compact />
                </td>
                <td className="max-w-[340px] px-3 py-2.5 align-top">
                  <Link href={`/jobs/${r.id}`} className="font-medium hover:underline">
                    {r.title}
                  </Link>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    {r.companyId ? (
                      <Link href={`/companies/${r.companyId}`} className="hover:underline">
                        {r.companyName}
                      </Link>
                    ) : (
                      <span>{r.companyName}</span>
                    )}
                    <StatusPill status={r.status} />
                    {r.userStatus === "applied" && <span className="rounded bg-muted px-1.5 text-[11px]">Applied</span>}
                    {r.userStatus === "rejected" && <span className="rounded bg-muted px-1.5 text-[11px]">Rejected</span>}
                  </div>
                </td>
                <td className="hidden px-3 py-2.5 align-top md:table-cell">
                  <div className="flex flex-col items-start gap-1">
                    <span className="text-xs">{placeLabel(r)}</span>
                    <ModeBadge mode={r.workMode} />
                  </div>
                </td>
                <td className="px-3 py-2.5 align-top text-xs">
                  <SalaryText min={r.salaryMinLpa} max={r.salaryMaxLpa} type={r.salaryType} />
                </td>
                <td className="hidden px-3 py-2.5 align-top text-xs lg:table-cell">{expText(r.experienceMin, r.experienceMax)}</td>
                <td className="hidden px-3 py-2.5 align-top text-xs xl:table-cell">
                  <a href={r.sourceUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground hover:underline">
                    {(r.sourceName).replace(/ careers$/, "")}
                    <ExternalLink className="size-3" />
                  </a>
                </td>
                <td className="hidden px-3 py-2.5 align-top text-xs sm:table-cell">
                  <div title={r.postedAt ? `Posted ${String(r.postedAt)}` : "Posting date unknown — showing discovery date"}>
                    {ago((r.postedAt) ?? (r.discoveredAt))}
                  </div>
                  <div
                    className={cn(
                      "text-[11px]",
                      fresh.tone === "fresh" ? "text-[var(--success-ink)]" : fresh.tone === "stale" ? "text-muted-foreground/70" : "text-muted-foreground",
                    )}
                  >
                    {fresh.label}
                    {!r.postedAt && " · date n/a"}
                  </div>
                </td>
                <td className="px-2 py-2 align-top">
                  <SaveButton jobId={r.id} saved={Boolean(r.saved)} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
