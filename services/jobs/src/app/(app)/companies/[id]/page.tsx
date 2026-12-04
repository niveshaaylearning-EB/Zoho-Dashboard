import Link from "next/link";
import { notFound } from "next/navigation";
import { desc, eq, inArray, or, sql } from "drizzle-orm";
import { ArrowLeft, ExternalLink, Globe } from "lucide-react";
import { getDb, schema } from "@/db";
import { searchJobs } from "@/lib/queries";
import { companyBoardConfigured } from "@/lib/sources/company-boards";
import { formatLpa } from "@/lib/parse/salary";
import { normalizeCompany } from "@/lib/parse/normalize";
import { ago, fmtDate } from "@/lib/format";
import { APPLICATION_STAGES } from "@/lib/defaults-data";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { StatTile } from "@/components/stat-tile";
import { JobTable } from "@/components/jobs/job-table";
import { CompanyForm } from "@/components/companies/company-form";
import { CompanyScanButton, DeleteCompanyButton } from "@/components/companies/company-controls";

async function load(id: number) {
  if (!Number.isInteger(id) || id <= 0) return null;
  const db = await getDb();
  const [c] = await db.select().from(schema.companies).where(eq(schema.companies.id, id));
  return c ?? null;
}

export async function generateMetadata({ params }: PageProps<"/companies/[id]">) {
  const { id } = await params;
  const c = await load(Number(id));
  return { title: c ? c.name : "Company" };
}

export default async function CompanyPage({ params }: PageProps<"/companies/[id]">) {
  const { id } = await params;
  const c = await load(Number(id));
  if (!c) notFound();
  const db = await getDb();
  const j = schema.jobs;

  const [current, previous, salary] = await Promise.all([
    searchJobs({ companyId: String(c.id), status: "open", view: "all", sort: "match", pageSize: "50" }),
    searchJobs({ companyId: String(c.id), status: "closed", view: "all", sort: "newest", pageSize: "25" }),
    db
      .select({
        type: j.salaryType,
        n: sql<number>`count(*)::int`,
        min: sql<number | null>`min(${j.salaryMinLpa})`,
        max: sql<number | null>`max(${j.salaryMaxLpa})`,
      })
      .from(j)
      .where(eq(j.companyId, c.id))
      .groupBy(j.salaryType),
  ]);

  // Applications linked to this company's jobs, or recorded manually under the same company name.
  const jobIds = (await db.select({ id: j.id }).from(j).where(eq(j.companyId, c.id))).map((r) => r.id);
  const norm = normalizeCompany(c.name);
  const appsAll = await db
    .select()
    .from(schema.applications)
    .where(jobIds.length ? or(inArray(schema.applications.jobId, jobIds), sql`lower(${schema.applications.companyName}) = lower(${c.name})`) : sql`lower(${schema.applications.companyName}) = lower(${c.name})`)
    .orderBy(desc(schema.applications.updatedAt));
  const apps = appsAll.filter((a) => a.jobId != null || normalizeCompany(a.companyName) === norm);
  const stageLabel = Object.fromEntries(APPLICATION_STAGES.map((s) => [s.key, s.label]));
  const adv = salary.find((s) => s.type === "advertised");
  const est = salary.find((s) => s.type === "estimated");
  const undisclosed = salary.find((s) => s.type === "undisclosed")?.n ?? 0;
  const strong = current.rows.filter((r) => (r.score ?? 0) >= 70).length;
  const configured = companyBoardConfigured(c);

  return (
    <div className="space-y-6">
      <div>
        <Link href="/companies" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-3" /> Companies
        </Link>
        <div className="mt-2 flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-semibold tracking-tight">{c.name}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              {c.industry && <span>{c.industry}</span>}
              {c.headquarters && <span>· {c.headquarters}</span>}
              {c.employeeCount && <span>· {c.employeeCount} employees</span>}
              {c.isPreferred && <Badge variant="secondary">Target company</Badge>}
              {c.isMonitored && <Badge variant="outline">Monitored ({c.atsType})</Badge>}
              {c.isInternational && <Badge variant="outline">International: India and open-to-India remote roles only</Badge>}
            </div>
            <div className="mt-1 flex flex-wrap gap-3 text-sm">
              {c.website && (
                <a href={c.website} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline">
                  <Globe className="size-3.5" /> Website
                </a>
              )}
              {c.careersUrl && (
                <a href={c.careersUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline">
                  <ExternalLink className="size-3.5" /> Careers page
                </a>
              )}
            </div>
          </div>
          <div className="flex gap-2">
            <CompanyScanButton id={c.id} configured={configured} />
            <DeleteCompanyButton id={c.id} name={c.name} />
          </div>
        </div>
        {c.lastMonitoredAt && (
          <p className="mt-2 text-xs text-muted-foreground">
            Last checked {ago(c.lastMonitoredAt)} — {c.lastMonitorStatus}
          </p>
        )}
        {c.notes && <p className="mt-2 max-w-3xl whitespace-pre-line text-xs text-muted-foreground">{c.notes}</p>}
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatTile label="Open relevant jobs" value={current.total} />
        <StatTile label="Strong matches (70+)" value={strong} />
        <StatTile label="Your applications" value={apps.length} />
        <StatTile
          label="Advertised salary seen"
          value={adv ? formatLpa(adv.min, adv.max) : "—"}
          sub={`${adv?.n ?? 0} advertised · ${est?.n ?? 0} estimated · ${undisclosed} undisclosed`}
        />
      </div>
      {est && (
        <p className="-mt-3 text-xs text-muted-foreground">
          Estimated salaries (from aggregator predictions) range {formatLpa(est.min, est.max)} — they are not stated by the employer and are kept separate.
        </p>
      )}

      {c.profile && (
        <Card size="sm">
          <CardHeader>
            <CardTitle className="text-sm">Company profile</CardTitle>
          </CardHeader>
          <CardContent className="text-sm whitespace-pre-wrap">{c.profile}</CardContent>
        </Card>
      )}

      <section className="space-y-2">
        <h2 className="text-sm font-medium">Current openings</h2>
        <JobTable rows={current.rows} emptyTitle="No open relevant jobs stored" emptyHint={configured ? "Run “Scan openings now” to check the careers source." : "Set a careers source below, or import a posting by URL from Discover Jobs."} />
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-medium">Application history</h2>
        {apps.length ? (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Position</th>
                  <th className="px-3 py-2 font-medium">Stage</th>
                  <th className="px-3 py-2 font-medium">Applied</th>
                  <th className="px-3 py-2 font-medium">Recruiter</th>
                  <th className="px-3 py-2 font-medium">Salary discussed</th>
                  <th className="px-3 py-2 font-medium">Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {apps.map((a) => (
                  <tr key={a.id}>
                    <td className="px-3 py-2">
                      <Link href={`/tracker?app=${a.id}`} className="font-medium hover:underline">
                        {a.position}
                      </Link>
                    </td>
                    <td className="px-3 py-2 text-xs">{stageLabel[a.stage] ?? a.stage}</td>
                    <td className="px-3 py-2 text-xs">{fmtDate(a.appliedAt)}</td>
                    <td className="px-3 py-2 text-xs">{[a.recruiterName, a.recruiterEmail].filter(Boolean).join(" · ") || "—"}</td>
                    <td className="px-3 py-2 text-xs">{a.salaryOffered ?? "—"}</td>
                    <td className="px-3 py-2 text-xs text-muted-foreground">{ago(a.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No applications to {c.name} yet.</p>
        )}
      </section>

      {previous.rows.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-medium">Previous openings (closed)</h2>
          <JobTable rows={previous.rows} />
        </section>
      )}

      <Card size="sm" id="edit">
        <CardHeader>
          <CardTitle className="text-sm">Edit company</CardTitle>
          <CardDescription className="text-xs">Profile, notes and careers source for automatic monitoring.</CardDescription>
        </CardHeader>
        <CardContent>
          <CompanyForm
            initial={{
              id: c.id,
              name: c.name,
              industry: c.industry,
              website: c.website,
              careersUrl: c.careersUrl,
              atsType: c.atsType,
              atsSlug: c.atsSlug,
              headquarters: c.headquarters,
              employeeCount: c.employeeCount,
              profile: c.profile,
              notes: c.notes,
              isPreferred: c.isPreferred,
              isMonitored: c.isMonitored,
              isInternational: c.isInternational,
            }}
          />
        </CardContent>
      </Card>
    </div>
  );
}
