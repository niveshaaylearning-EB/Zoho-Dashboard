import Link from "next/link";
import { and, eq, gte, ne, sql, type SQL } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { getPrefs } from "@/lib/settings";
import { SALARY_BANDS, TAX_ASSUMPTIONS, estimateMonthlyInHand, formatINR, formatLpa, monthlyGross } from "@/lib/parse/salary";
import { cn } from "@/lib/utils";
import { PageHeader, StatTile } from "@/components/stat-tile";
import { ChartCard, OrderedColumns } from "@/components/charts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ScoreBadge } from "@/components/jobs/badges";
import { InHandCalculator } from "@/components/salary/in-hand-calculator";

export const metadata = { title: "Salary Intelligence" };

const TYPES = [
  { key: "advertised", label: "Advertised" },
  { key: "estimated", label: "Estimated" },
  { key: "disclosed", label: "All with a figure" },
] as const;

export default async function SalaryPage({ searchParams }: PageProps<"/salary">) {
  const sp = await searchParams;
  const type = (typeof sp.type === "string" && TYPES.some((t) => t.key === sp.type) ? sp.type : "advertised") as (typeof TYPES)[number]["key"];
  const minLpa = typeof sp.min === "string" && isFinite(Number(sp.min)) ? Number(sp.min) : null;
  const db = await getDb();
  const prefs = await getPrefs();
  const j = schema.jobs;
  const m = schema.jobMatches;
  // India-based roles only: international remote pay is in other currencies and follows other markets.
  const open = and(eq(j.status, "open"), ne(j.userStatus, "rejected"), eq(j.country, "India"))!;

  // Band constants come from code (not user input), so they are inlined rather than bound as parameters.
  const col = `"jobs"."salary_max_lpa"`;
  const bandSql = sql.raw(
    `case ${SALARY_BANDS.map((b) => (b.max === Infinity ? `when ${col} >= ${b.min} then '${b.key}'` : `when ${col} >= ${b.min} and ${col} < ${b.max} then '${b.key}'`)).join(" ")} else 'undisclosed' end`,
  ) as SQL<string>;

  const toLpa = (monthly: number) => (monthly * 12) / 1e5;
  const minimumLpa = toLpa(prefs.minMonthlySalary);
  const idealLo = toLpa(prefs.idealMonthlyMin);
  const idealHi = toLpa(prefs.idealMonthlyMax);
  const adv = eq(j.salaryType, "advertised");

  const typeCond: SQL = type === "disclosed" ? ne(j.salaryType, "undisclosed") : eq(j.salaryType, type);
  const [bandRows, [fit], byCategory, byCity, list] = await Promise.all([
    db
      .select({ type: j.salaryType, band: bandSql, n: sql<number>`count(*)::int` })
      .from(j)
      .where(open)
      .groupBy(j.salaryType, sql`2`),
    db
      .select({
        total: sql<number>`count(*)::int`,
        advertised: sql<number>`count(*) filter (where ${adv})::int`,
        estimated: sql<number>`count(*) filter (where ${j.salaryType} = 'estimated')::int`,
        undisclosed: sql<number>`count(*) filter (where ${j.salaryType} = 'undisclosed')::int`,
        meetsMin: sql<number>`count(*) filter (where ${adv} and ${j.salaryMaxLpa} >= ${minimumLpa})::int`,
        ideal: sql<number>`count(*) filter (where ${adv} and ${j.salaryMaxLpa} >= ${idealLo} and coalesce(${j.salaryMinLpa}, ${j.salaryMaxLpa}) <= ${idealHi})::int`,
        preferred: sql<number>`count(*) filter (where ${adv} and ${j.salaryMaxLpa} >= ${prefs.preferredLpaMin})::int`,
        high: sql<number>`count(*) filter (where ${adv} and ${j.salaryMaxLpa} >= ${prefs.highPayingLpa})::int`,
      })
      .from(j)
      .where(open),
    db
      .select({
        key: sql<string>`coalesce(${j.categoryKey}, 'uncategorised')`,
        n: sql<number>`count(*)::int`,
        min: sql<number>`min(coalesce(${j.salaryMinLpa}, ${j.salaryMaxLpa}))`,
        median: sql<number>`percentile_cont(0.5) within group (order by ${j.salaryMaxLpa})`,
        max: sql<number>`max(${j.salaryMaxLpa})`,
      })
      .from(j)
      .where(and(open, adv))
      .groupBy(sql`1`)
      .orderBy(sql`4 desc`),
    db
      .select({
        key: sql<string>`case when ${j.workMode} = 'remote' then 'Remote' else coalesce(${j.city}, 'Unspecified') end`,
        n: sql<number>`count(*)::int`,
        median: sql<number>`percentile_cont(0.5) within group (order by ${j.salaryMaxLpa})`,
        max: sql<number>`max(${j.salaryMaxLpa})`,
      })
      .from(j)
      .where(and(open, adv))
      .groupBy(sql`1`)
      .orderBy(sql`2 desc`)
      .limit(12),
    db
      .select({
        id: j.id,
        title: j.title,
        companyName: j.companyName,
        city: j.city,
        workMode: j.workMode,
        salaryMinLpa: j.salaryMinLpa,
        salaryMaxLpa: j.salaryMaxLpa,
        salaryType: j.salaryType,
        salaryFixedLpa: j.salaryFixedLpa,
        salaryVariableLpa: j.salaryVariableLpa,
        score: m.score,
        method: m.method,
      })
      .from(j)
      .leftJoin(m, eq(m.jobId, j.id))
      .where(and(open, typeCond, minLpa != null ? gte(j.salaryMaxLpa, minLpa) : undefined))
      .orderBy(sql`${j.salaryMaxLpa} desc nulls last`, sql`${m.score} desc nulls last`)
      .limit(150),
  ]);

  const bandData = (t: string) =>
    SALARY_BANDS.map((b) => ({ label: b.label.replace(" LPA", ""), value: bandRows.find((r) => r.type === t && r.band === b.key)?.n ?? 0 }));
  const categories = await db.select({ key: schema.searchCategories.key, name: schema.searchCategories.name }).from(schema.searchCategories);
  const catName = (k: string) => categories.find((c) => c.key === k)?.name ?? (k === "uncategorised" ? "Uncategorised" : k);
  const pct = (n: number) => (fit.total ? `${Math.round((n / fit.total) * 100)}% of open jobs` : undefined);
  const href = (p: Record<string, string | number | null>) => {
    const q = new URLSearchParams();
    const merged = { type, min: minLpa, ...p };
    for (const [k, v] of Object.entries(merged)) if (v != null) q.set(k, String(v));
    return `/salary?${q}`;
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Salary Intelligence"
        description="Advertised, estimated and undisclosed salaries are kept separate. Estimated figures are aggregator predictions, not employer statements; no salary is ever inferred by this app. Figures cover roles in India; international remote roles, paid in other currencies, are left out (find them in Discover with Region → International remote)."
      />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
        <StatTile label="Advertised salary" value={fit.advertised} sub={pct(fit.advertised)} />
        <StatTile label="Estimated (aggregator)" value={fit.estimated} sub={pct(fit.estimated)} />
        <StatTile label="Not disclosed" value={fit.undisclosed} sub={pct(fit.undisclosed)} />
        <StatTile label={`Meets your minimum (${formatINR(prefs.minMonthlySalary)}/mo)`} value={fit.meetsMin} sub="advertised only" href={`/jobs?salaryType=advertised&minLpa=${minimumLpa.toFixed(1)}`} />
        <StatTile label={`In ideal range (${formatINR(prefs.idealMonthlyMin)}–${formatINR(prefs.idealMonthlyMax)}/mo)`} value={fit.ideal} sub="advertised only" />
        <StatTile label={`₹${prefs.preferredLpaMin} LPA and above`} value={fit.preferred} sub="advertised only" href={`/jobs?salaryType=advertised&minLpa=${prefs.preferredLpaMin}`} />
        <StatTile label={`High-paying (₹${prefs.highPayingLpa} LPA+)`} value={fit.high} sub="advertised only" href={`/jobs?salaryType=advertised&minLpa=${prefs.highPayingLpa}`} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard title="Advertised salary bands" description="Open jobs by the top of the advertised CTC range" data={bandData("advertised")} empty="No advertised salaries yet.">
          <OrderedColumns data={bandData("advertised")} />
        </ChartCard>
        <ChartCard title="Estimated salary bands" description="Aggregator predictions (e.g. Adzuna) — not stated by the employer" data={bandData("estimated")} empty="No estimated salaries yet.">
          <OrderedColumns data={bandData("estimated")} />
        </ChartCard>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card size="sm">
          <CardHeader>
            <CardTitle className="text-sm">Advertised salary by role category</CardTitle>
          </CardHeader>
          <CardContent>
            <StatsTable rows={byCategory.map((r) => ({ label: catName(r.key), n: r.n, min: r.min, median: r.median, max: r.max }))} />
          </CardContent>
        </Card>
        <Card size="sm">
          <CardHeader>
            <CardTitle className="text-sm">Advertised salary by location</CardTitle>
          </CardHeader>
          <CardContent>
            <StatsTable rows={byCity.map((r) => ({ label: r.key, n: r.n, min: null, median: r.median, max: r.max }))} />
          </CardContent>
        </Card>
        <Card size="sm">
          <CardHeader>
            <CardTitle className="text-sm">In-hand calculator</CardTitle>
            <CardDescription className="text-xs">An estimate, not payroll advice.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <InHandCalculator initialLpa={prefs.preferredLpaMin} />
            <details className="text-[11px] text-muted-foreground">
              <summary className="cursor-pointer">Assumptions</summary>
              <ul className="mt-1 ml-4 list-disc space-y-0.5">
                <li>{TAX_ASSUMPTIONS.regime} (verify for the current year); rebate up to ₹{(TAX_ASSUMPTIONS.rebateLimit / 1e5).toFixed(0)} L taxable income with marginal relief; {TAX_ASSUMPTIONS.cess * 100}% cess.</li>
                <li>Standard deduction ₹{TAX_ASSUMPTIONS.standardDeduction.toLocaleString("en-IN")}.</li>
                <li>Basic = {TAX_ASSUMPTIONS.basicPctOfCtc * 100}% of CTC; employer and employee PF {TAX_ASSUMPTIONS.employeePfPct * 100}% each on basic capped at ₹15,000/month.</li>
                <li>Professional tax ₹{TAX_ASSUMPTIONS.professionalTaxAnnual.toLocaleString("en-IN")}/year. Gratuity, insurance and variable pay timing are ignored.</li>
              </ul>
            </details>
          </CardContent>
        </Card>
      </div>

      <section className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="mr-auto text-sm font-medium">Jobs by salary</h2>
          <div className="flex rounded-lg border p-0.5">
            {TYPES.map((t) => (
              <Link key={t.key} href={href({ type: t.key })} className={cn("rounded-md px-2.5 py-1 text-xs", type === t.key ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}>
                {t.label}
              </Link>
            ))}
          </div>
          <div className="flex rounded-lg border p-0.5">
            {[null, 6, 10, 12, 15, 20].map((v) => (
              <Link key={String(v)} href={href({ min: v })} className={cn("rounded-md px-2.5 py-1 text-xs", minLpa === v ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}>
                {v == null ? "Any" : `₹${v}L+`}
              </Link>
            ))}
          </div>
        </div>
        {list.length ? (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Job</th>
                  <th className="px-3 py-2 font-medium">Annual CTC</th>
                  <th className="px-3 py-2 font-medium">Type</th>
                  <th className="px-3 py-2 text-right font-medium">Monthly gross</th>
                  <th className="px-3 py-2 text-right font-medium">Est. monthly in-hand</th>
                  <th className="px-3 py-2 font-medium">Fixed / variable</th>
                  <th className="px-3 py-2 font-medium">Match</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {list.map((r) => {
                  const lo = r.salaryMinLpa ?? r.salaryMaxLpa;
                  const hi = r.salaryMaxLpa;
                  const range = (a: number | null, b: number | null) => (a != null && b != null && Math.abs(a - b) > 1 ? `${formatINR(a)}–${formatINR(b)}` : formatINR(b ?? a));
                  const isAdv = r.salaryType === "advertised";
                  return (
                    <tr key={r.id} className="hover:bg-muted/30">
                      <td className="px-3 py-2">
                        <Link href={`/jobs/${r.id}`} className="font-medium hover:underline">
                          {r.title}
                        </Link>
                        <div className="text-xs text-muted-foreground">
                          {r.companyName} · {r.workMode === "remote" ? "Remote" : (r.city ?? "—")}
                        </div>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap tabular">{formatLpa(r.salaryMinLpa, r.salaryMaxLpa)}</td>
                      <td className="px-3 py-2 text-xs">{isAdv ? "Advertised" : "Estimated"}</td>
                      <td className="px-3 py-2 text-right text-xs whitespace-nowrap tabular">{range(monthlyGross(lo), monthlyGross(hi))}</td>
                      <td className="px-3 py-2 text-right text-xs whitespace-nowrap tabular">
                        {isAdv && lo != null && hi != null ? range(estimateMonthlyInHand(lo).monthly, estimateMonthlyInHand(hi).monthly) : <span className="text-muted-foreground">—</span>}
                      </td>
                      <td className="px-3 py-2 text-xs whitespace-nowrap">
                        {r.salaryFixedLpa != null || r.salaryVariableLpa != null ? `${r.salaryFixedLpa != null ? `₹${r.salaryFixedLpa} L fixed` : ""}${r.salaryFixedLpa != null && r.salaryVariableLpa != null ? " + " : ""}${r.salaryVariableLpa != null ? `₹${r.salaryVariableLpa} L variable` : ""}` : <span className="text-muted-foreground">Not stated</span>}
                      </td>
                      <td className="px-3 py-2">
                        <ScoreBadge score={r.score} method={r.method} compact />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="rounded-lg border border-dashed py-10 text-center text-sm text-muted-foreground">No open jobs with {type === "disclosed" ? "a salary figure" : `${type} salaries`} in this range yet.</p>
        )}
        <p className="text-xs text-muted-foreground">In-hand estimates are shown only for advertised salaries. Monthly gross = annual CTC ÷ 12.</p>
      </section>
    </div>
  );
}

function StatsTable({ rows }: { rows: { label: string; n: number; min: number | null; median: number | null; max: number | null }[] }) {
  if (!rows.length) return <p className="text-xs text-muted-foreground">No advertised salaries yet.</p>;
  const f = (v: number | null) => (v == null ? "—" : `₹${Number(v).toFixed(1)}`);
  const showMin = rows.some((r) => r.min != null);
  return (
    <table className="w-full text-xs">
      <thead className="text-left text-muted-foreground">
        <tr>
          <th className="py-1 font-medium" />
          <th className="py-1 text-right font-medium">Jobs</th>
          {showMin && <th className="py-1 text-right font-medium">Low</th>}
          <th className="py-1 text-right font-medium">Median top</th>
          <th className="py-1 text-right font-medium">High</th>
        </tr>
      </thead>
      <tbody className="divide-y tabular">
        {rows.map((r) => (
          <tr key={r.label}>
            <td className="py-1">{r.label}</td>
            <td className="py-1 text-right">{r.n}</td>
            {showMin && <td className="py-1 text-right">{f(r.min)}</td>}
            <td className="py-1 text-right">{f(r.median)}</td>
            <td className="py-1 text-right">{f(r.max)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <td colSpan={5} className="pt-1 text-[11px] text-muted-foreground">
            Figures in ₹ LPA, from advertised salaries only.
          </td>
        </tr>
      </tfoot>
    </table>
  );
}
