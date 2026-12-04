import Link from "next/link";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { searchJobs, filterOptions, type JobFilters } from "@/lib/queries";
import { getCategories } from "@/lib/settings";
import { JobTable } from "./job-table";
import { FilterPanel, Pagination, QuickFilters, SortSelect, type SP } from "./filters";

/** Shared list view for Discover / Recommended / Saved: server-side filtering, sorting and pagination. */
export async function JobsBrowser({
  base,
  searchParams,
  preset = {},
  hide,
  emptyTitle,
  emptyHint,
}: {
  base: string;
  searchParams: Record<string, string | string[] | undefined>;
  preset?: JobFilters;
  hide?: string[];
  emptyTitle?: string;
  emptyHint?: React.ReactNode;
}) {
  const sp: SP = Object.fromEntries(Object.entries(searchParams).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  const filters: JobFilters = { ...preset, ...Object.fromEntries(Object.entries(sp).filter(([, v]) => v != null && v !== "")) };
  const [result, options, categories] = await Promise.all([searchJobs(filters), filterOptions(), getCategories()]);
  const exportQs = new URLSearchParams(Object.entries(filters).filter(([k, v]) => v != null && v !== "" && k !== "page") as [string, string][]).toString();
  return (
    <div className="space-y-3">
      <QuickFilters base={base} sp={sp} />
      <FilterPanel base={base} sp={sp} options={options} categories={categories} hide={hide} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SortSelect base={base} sp={sp} />
        <Button variant="ghost" size="sm" render={<Link href={`/api/export/jobs.csv${exportQs ? `?${exportQs}` : ""}`} prefetch={false} />}>
          <Download /> Export CSV
        </Button>
      </div>
      <JobTable rows={result.rows} emptyTitle={emptyTitle} emptyHint={emptyHint} />
      <Pagination base={base} sp={sp} page={result.page} pages={result.pages} total={result.total} />
    </div>
  );
}
