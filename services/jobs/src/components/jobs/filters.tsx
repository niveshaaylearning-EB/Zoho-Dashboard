import Link from "next/link";
import { SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { SENIORITY_LABELS } from "@/lib/parse/job-fields";
import { SOURCE_BY_KEY } from "@/lib/sources/registry";
import { withBase } from "@/lib/base-path";
import type { JobFilters } from "@/lib/queries";
import { cn } from "@/lib/utils";

export type SP = Record<string, string | undefined>;

export function hrefWith(base: string, current: SP, patch: SP) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...current, ...patch })) if (v != null && v !== "" && k !== "page") p.set(k, v);
  if (patch.page) p.set("page", patch.page);
  const s = p.toString();
  return s ? `${base}?${s}` : base;
}

const QUICK: { label: string; patch: SP }[] = [
  { label: "Posted today", patch: { posted: "0" } },
  { label: "Last 24 hours", patch: { posted: "1" } },
  { label: "Last 3 days", patch: { posted: "3" } },
  { label: "Last 7 days", patch: { posted: "7" } },
  { label: "Last 15 days", patch: { posted: "15" } },
  { label: "Last 30 days", patch: { posted: "30" } },
  { label: "Remote only", patch: { mode: "remote" } },
  { label: "International remote", patch: { region: "international" } },
  { label: "Above ₹10 LPA", patch: { minLpa: "10" } },
  { label: "Above ₹15 LPA", patch: { minLpa: "15" } },
  { label: "85%+ match", patch: { minScore: "85" } },
];

export function QuickFilters({ base, sp }: { base: string; sp: SP }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {QUICK.map((q) => {
        const active = Object.entries(q.patch).every(([k, v]) => sp[k] === v);
        const unset = Object.fromEntries(Object.keys(q.patch).map((k) => [k, ""]));
        return (
          <Link
            key={q.label}
            href={hrefWith(base, sp, active ? unset : q.patch)}
            className={cn(
              "rounded-full border px-2.5 py-0.5 text-xs transition-colors",
              active ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted",
            )}
            aria-pressed={active}
          >
            {q.label}
          </Link>
        );
      })}
    </div>
  );
}

const FILTER_KEYS: (keyof JobFilters)[] = [
  "q",
  "title",
  "company",
  "industry",
  "location",
  "region",
  "mode",
  "minLpa",
  "maxLpa",
  "minMonthly",
  "maxMonthly",
  "expMin",
  "expMax",
  "type",
  "posted",
  "source",
  "minScore",
  "seniority",
  "education",
  "category",
  "salaryType",
  "status",
  "view",
];

export function activeFilterCount(sp: SP) {
  return FILTER_KEYS.filter((k) => sp[k] != null && sp[k] !== "" && !(k === "status" && sp[k] === "open")).length;
}

export function FilterPanel({
  base,
  sp,
  options,
  categories,
  hide = [],
}: {
  base: string;
  sp: SP;
  options: { sources: { key: string; name: string }[]; cities: string[]; industries: string[] };
  categories: { key: string; name: string }[];
  hide?: string[];
}) {
  const v = (k: string) => sp[k] ?? "";
  const count = activeFilterCount(sp);
  return (
    <details className="group rounded-lg border bg-card" open={count > 0 ? undefined : undefined}>
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm select-none">
        <SlidersHorizontal className="size-4" />
        Filters
        {count > 0 && <span className="rounded-full bg-primary px-1.5 text-[10px] text-primary-foreground">{count}</span>}
        <span className="ml-auto text-xs text-muted-foreground group-open:hidden">Show</span>
        <span className="ml-auto hidden text-xs text-muted-foreground group-open:inline">Hide</span>
      </summary>
      {/* A plain GET form: Next doesn't add the basePath to it (Links above get it automatically). */}
      <form action={withBase(base)} className="grid gap-3 border-t p-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
        {sp.sort && <input type="hidden" name="sort" value={sp.sort} />}
        <Field label="Keywords">
          <Input name="q" defaultValue={v("q")} placeholder="Any text" />
        </Field>
        <Field label="Job title">
          <Input name="title" defaultValue={v("title")} placeholder="e.g. operations manager" />
        </Field>
        <Field label="Company">
          <Input name="company" defaultValue={v("company")} />
        </Field>
        <Field label="Industry">
          <Input name="industry" defaultValue={v("industry")} list="industry-options" placeholder="e.g. Fintech" />
          <datalist id="industry-options">
            {options.industries.map((i) => (
              <option key={i} value={i} />
            ))}
          </datalist>
        </Field>
        <Field label="Location">
          <Input name="location" defaultValue={v("location")} list="city-options" placeholder="City or 'Remote'" />
          <datalist id="city-options">
            <option value="Remote" />
            {options.cities.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </Field>
        <Field label="Region">
          <NativeSelect name="region" defaultValue={v("region")}>
            <option value="">India and international</option>
            <option value="india">India only</option>
            <option value="international">International remote (open to India)</option>
          </NativeSelect>
        </Field>
        <Field label="Work mode">
          <NativeSelect name="mode" defaultValue={v("mode")}>
            <option value="">Any</option>
            <option value="remote">Remote</option>
            <option value="hybrid">Hybrid</option>
            <option value="office">Office</option>
            <option value="remote,hybrid">Remote or hybrid</option>
            <option value="unknown">Not stated</option>
          </NativeSelect>
        </Field>
        <Field label="Min annual CTC (LPA)">
          <Input name="minLpa" type="number" step="0.5" min="0" defaultValue={v("minLpa")} />
        </Field>
        <Field label="Max annual CTC (LPA)">
          <Input name="maxLpa" type="number" step="0.5" min="0" defaultValue={v("maxLpa")} />
        </Field>
        <Field label="Min monthly salary (₹)">
          <Input name="minMonthly" type="number" step="5000" min="0" defaultValue={v("minMonthly")} />
        </Field>
        <Field label="Max monthly salary (₹)">
          <Input name="maxMonthly" type="number" step="5000" min="0" defaultValue={v("maxMonthly")} />
        </Field>
        <Field label="Salary information">
          <NativeSelect name="salaryType" defaultValue={v("salaryType")}>
            <option value="">Any</option>
            <option value="advertised">Advertised</option>
            <option value="estimated">Estimated by job board</option>
            <option value="undisclosed">Not disclosed</option>
          </NativeSelect>
        </Field>
        <Field label="Requires at most (yrs)">
          <Input name="expMax" type="number" min="0" max="40" defaultValue={v("expMax")} placeholder="e.g. 7" />
        </Field>
        <Field label="Employment type">
          <NativeSelect name="type" defaultValue={v("type")}>
            <option value="">Any</option>
            <option value="full-time">Full-time</option>
            <option value="contract">Contract</option>
            <option value="part-time">Part-time</option>
            <option value="unknown">Not stated</option>
          </NativeSelect>
        </Field>
        <Field label="Date posted">
          <NativeSelect name="posted" defaultValue={v("posted")}>
            <option value="">Any time</option>
            <option value="0">Today</option>
            <option value="1">Last 24 hours</option>
            <option value="3">Last 3 days</option>
            <option value="7">Last 7 days</option>
            <option value="15">Last 15 days</option>
            <option value="30">Last 30 days</option>
          </NativeSelect>
        </Field>
        <Field label="Job portal / source">
          <NativeSelect name="source" defaultValue={v("source")}>
            <option value="">All sources</option>
            {options.sources.map((s) => (
              <option key={s.key} value={s.key}>
                {SOURCE_BY_KEY[s.key]?.name ?? s.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        {!hide.includes("minScore") && (
          <Field label="Min AI match score">
            <NativeSelect name="minScore" defaultValue={v("minScore")}>
              <option value="">Any</option>
              <option value="85">85+ (Excellent)</option>
              <option value="70">70+ (Good)</option>
              <option value="50">50+ (Moderate)</option>
            </NativeSelect>
          </Field>
        )}
        <Field label="Seniority">
          <NativeSelect name="seniority" defaultValue={v("seniority")}>
            <option value="">Any</option>
            {Object.entries(SENIORITY_LABELS).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Education mentioned">
          <NativeSelect name="education" defaultValue={v("education")}>
            <option value="">Any</option>
            <option value="Graduate">Graduate</option>
            <option value="MBA">MBA / PG</option>
            <option value="CA">CA / CFA / CMA</option>
          </NativeSelect>
        </Field>
        <Field label="Category">
          <NativeSelect name="category" defaultValue={v("category")}>
            <option value="">All categories</option>
            {categories.map((c) => (
              <option key={c.key} value={c.key}>
                {c.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        {!hide.includes("view") && (
          <Field label="Show">
            <NativeSelect name="view" defaultValue={v("view")}>
              <option value="">Hide rejected</option>
              <option value="new">Not yet actioned</option>
              <option value="saved">Saved only</option>
              <option value="applied">Applied only</option>
              <option value="rejected">Rejected only</option>
              <option value="all">Everything</option>
            </NativeSelect>
          </Field>
        )}
        <Field label="Posting status">
          <NativeSelect name="status" defaultValue={v("status") || "open"}>
            <option value="open">Open</option>
            <option value="closed">Closed / expired</option>
            <option value="all">All</option>
          </NativeSelect>
        </Field>
        <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-4 xl:col-span-6">
          <Button type="submit">Apply filters</Button>
          <Button variant="ghost" render={<Link href={base} />}>
            <X /> Clear all
          </Button>
        </div>
      </form>
    </details>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

export function SortSelect({ base, sp }: { base: string; sp: SP }) {
  const options = [
    ["relevant", "Most relevant"],
    ["match", "Highest match"],
    ["salary", "Highest salary"],
    ["newest", "Newest first"],
    ["company", "Company name"],
  ];
  return (
    <div className="flex flex-wrap items-center gap-1 text-xs">
      <span className="text-muted-foreground">Sort:</span>
      {options.map(([k, l]) => {
        const active = (sp.sort ?? "relevant") === k;
        return (
          <Link key={k} href={hrefWith(base, sp, { sort: k === "relevant" ? "" : k })} className={cn("rounded-md px-2 py-1", active ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}>
            {l}
          </Link>
        );
      })}
    </div>
  );
}

export function Pagination({ base, sp, page, pages, total }: { base: string; sp: SP; page: number; pages: number; total: number }) {
  if (pages <= 1) return <p className="mt-3 text-xs text-muted-foreground">{total.toLocaleString("en-IN")} job(s)</p>;
  return (
    <div className="mt-3 flex items-center justify-between text-xs">
      <span className="text-muted-foreground">
        {total.toLocaleString("en-IN")} jobs · page {page} of {pages}
      </span>
      <div className="flex gap-1">
        <Button variant="outline" size="sm" disabled={page <= 1} render={page > 1 ? <Link href={hrefWith(base, sp, { page: String(page - 1) })} /> : undefined}>
          Previous
        </Button>
        <Button variant="outline" size="sm" disabled={page >= pages} render={page < pages ? <Link href={hrefWith(base, sp, { page: String(page + 1) })} /> : undefined}>
          Next
        </Button>
      </div>
    </div>
  );
}
