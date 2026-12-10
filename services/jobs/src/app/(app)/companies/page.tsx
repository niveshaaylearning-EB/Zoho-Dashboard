import Link from "next/link";
import { and, asc, desc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { Search } from "lucide-react";
import { getDb, schema } from "@/db";
import { companyBoardConfigured } from "@/lib/sources/company-boards";
import { formatLpa } from "@/lib/parse/salary";
import { ago } from "@/lib/format";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/stat-tile";
import { Input } from "@/components/ui/input";
import { AddCompanyButton } from "@/components/companies/company-form";
import { MonitorSwitch, PreferredToggle } from "@/components/companies/company-controls";
import { withBase } from "@/lib/base-path";
import { byteOrder } from "@/lib/queries";

export const metadata = { title: "Company Intelligence" };

const VIEWS = [
  { key: "target", label: "Target companies" },
  { key: "monitored", label: "Monitored" },
  { key: "openings", label: "With strong matches" },
  { key: "all", label: "All companies" },
] as const;

export default async function CompaniesPage({ searchParams }: PageProps<"/companies">) {
  const sp = await searchParams;
  const view = (typeof sp.view === "string" ? sp.view : "target") as (typeof VIEWS)[number]["key"];
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const db = await getDb();
  const c = schema.companies;

  // Correlated subqueries need table-qualified outer columns: drizzle renders a bare "id" in single-table
  // selects, which is ambiguous inside a subquery over jobs.
  const cid = sql.raw(`"companies"."id"`);
  const cname = sql.raw(`"companies"."name"`);
  const openJobs = sql<number>`(select count(*)::int from jobs j where j.company_id = ${cid} and j.status = 'open')`;
  const strong = sql<number>`(select count(*)::int from jobs j join job_matches m on m.job_id = j.id where j.company_id = ${cid} and j.status = 'open' and j.user_status <> 'rejected' and m.score >= 70)`;
  const apps = sql<number>`(select count(*)::int from applications a left join jobs j on j.id = a.job_id where j.company_id = ${cid} or lower(a.company_name) = lower(${cname}))`;
  const salMin = sql<number | null>`(select min(j.salary_min_lpa) from jobs j where j.company_id = ${cid} and j.salary_type = 'advertised')`;
  const salMax = sql<number | null>`(select max(j.salary_max_lpa) from jobs j where j.company_id = ${cid} and j.salary_type = 'advertised')`;

  const conds: SQL[] = [];
  if (view === "target") conds.push(eq(c.isPreferred, true));
  if (view === "monitored") conds.push(eq(c.isMonitored, true));
  if (view === "openings") conds.push(sql`${strong} > 0`);
  if (q) {
    const qq = q.replace(/İ/g, "i"); // as PGlite: "İ" matches "i"
    conds.push(or(ilike(c.name, `%${qq}%`), ilike(c.industry, `%${qq}%`))!);
  }

  const rows = await db
    .select({
      id: c.id,
      name: c.name,
      industry: c.industry,
      website: c.website,
      atsType: c.atsType,
      atsSlug: c.atsSlug,
      careersUrl: c.careersUrl,
      isPreferred: c.isPreferred,
      isMonitored: c.isMonitored,
      lastMonitoredAt: c.lastMonitoredAt,
      lastMonitorStatus: c.lastMonitorStatus,
      openJobs,
      strong,
      apps,
      salMin,
      salMax,
    })
    .from(c)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(c.isPreferred), desc(strong), desc(openJobs), asc(byteOrder(c.name)))
    .limit(400);

  const [counts] = await db
    .select({
      target: sql<number>`count(*) filter (where ${c.isPreferred})::int`,
      monitored: sql<number>`count(*) filter (where ${c.isMonitored})::int`,
      all: sql<number>`count(*)::int`,
    })
    .from(c);

  return (
    <>
      <PageHeader
        title="Company Intelligence"
        description="Target employers, their openings, your applications and salary data seen in their listings. Companies from discovered jobs are added automatically."
        actions={<AddCompanyButton />}
      />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap rounded-lg border p-0.5">
          {VIEWS.map((v) => (
            <Link
              key={v.key}
              href={`/companies?view=${v.key}${q ? `&q=${encodeURIComponent(q)}` : ""}`}
              className={cn("rounded-md px-2.5 py-1 text-xs", view === v.key ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}
            >
              {v.label}
              {v.key === "target" && ` (${counts.target})`}
              {v.key === "monitored" && ` (${counts.monitored})`}
              {v.key === "all" && ` (${counts.all})`}
            </Link>
          ))}
        </div>
        <form className="relative ml-auto w-full sm:w-64" action={withBase("/companies")}>
          <input type="hidden" name="view" value={view} />
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input name="q" defaultValue={q} placeholder="Search companies or industry" className="h-8 pl-7" />
        </form>
      </div>

      {rows.length ? (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr>
                <th className="w-8 px-2 py-2" aria-label="Target" />
                <th className="px-3 py-2 font-medium">Company</th>
                <th className="px-3 py-2 font-medium">Industry</th>
                <th className="px-3 py-2 text-right font-medium">Open jobs</th>
                <th className="px-3 py-2 text-right font-medium">Strong matches</th>
                <th className="px-3 py-2 text-right font-medium">Applications</th>
                <th className="px-3 py-2 font-medium">Advertised salary seen</th>
                <th className="px-3 py-2 font-medium">Careers monitoring</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((r) => {
                const configured = companyBoardConfigured(r);
                return (
                  <tr key={r.id} className="hover:bg-muted/30">
                    <td className="px-2 py-2">
                      <PreferredToggle id={r.id} value={r.isPreferred} />
                    </td>
                    <td className="px-3 py-2">
                      <Link href={`/companies/${r.id}`} className="font-medium hover:underline">
                        {r.name}
                      </Link>
                    </td>
                    <td className="px-3 py-2 text-xs text-muted-foreground">{r.industry ?? "—"}</td>
                    <td className="px-3 py-2 text-right tabular">{r.openJobs || <span className="text-muted-foreground">0</span>}</td>
                    <td className="px-3 py-2 text-right tabular">
                      {r.strong ? (
                        <Link href={`/companies/${r.id}`} className="font-medium text-[var(--success-ink)] hover:underline">
                          {r.strong}
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">0</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right tabular">{r.apps || <span className="text-muted-foreground">0</span>}</td>
                    <td className="px-3 py-2 text-xs tabular">{r.salMax != null || r.salMin != null ? formatLpa(r.salMin, r.salMax) : <span className="text-muted-foreground">—</span>}</td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-2">
                        <MonitorSwitch id={r.id} value={r.isMonitored} configured={configured} />
                        <span className="text-xs text-muted-foreground">
                          {configured ? (
                            <>
                              {r.atsType}
                              {r.lastMonitoredAt && (
                                <span className={cn(r.lastMonitorStatus?.startsWith("error") && "text-destructive")}> · {r.lastMonitorStatus?.startsWith("error") ? "error" : "checked"} {ago(r.lastMonitoredAt)}</span>
                              )}
                            </>
                          ) : (
                            <Link href={`/companies/${r.id}#edit`} className="underline">
                              set source
                            </Link>
                          )}
                        </span>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="rounded-lg border border-dashed py-10 text-center text-sm text-muted-foreground">No companies match this view.</p>
      )}
      <p className="mt-3 text-xs text-muted-foreground">
        Monitoring reads only public job-board APIs (Greenhouse, Lever, Ashby, SmartRecruiters) or careers pages that publish structured job data and allow it in robots.txt. Only openings relevant to your profile are stored.
      </p>
    </>
  );
}
