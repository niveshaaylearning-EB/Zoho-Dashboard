import "server-only";
import { and, asc, desc, eq, gte, ilike, inArray, isNull, lte, ne, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { INTERVIEW_STAGES, STAGE_ORDER, SUBMITTED_STAGES } from "@/lib/defaults-data";

const j = schema.jobs;
const m = schema.jobMatches;

/** IST is a fixed UTC+05:30 offset, so day grouping doesn't depend on DB timezone data. */
const IST = sql.raw("interval '330 minutes'");
/**
 * Text sorted byte by byte (the "C" collation), as the embedded PGlite database always did: the shared
 * PostgreSQL server's default collation sorts linguistically (case-insensitive first), which would reorder
 * company, source and city lists.
 */
export const byteOrder = (col: SQL | SQLWrapper) => sql`${col} collate "C"`;
export const postedOrDiscovered = sql`coalesce(${j.postedAt}, ${j.discoveredAt})`;

export type JobFilters = {
  q?: string;
  title?: string;
  company?: string;
  industry?: string;
  location?: string;
  region?: string; // india | international
  mode?: string; // comma list
  minLpa?: string;
  maxLpa?: string;
  minMonthly?: string;
  maxMonthly?: string;
  expMax?: string; // jobs requiring at most N years
  expMin?: string;
  type?: string;
  posted?: string; // days
  source?: string;
  minScore?: string;
  seniority?: string;
  education?: string;
  category?: string;
  salaryType?: string;
  status?: string; // open | all | closed
  view?: string; // all | saved | rejected | applied | new
  companyId?: string;
  sort?: string;
  page?: string;
  pageSize?: string;
};

const num = (v?: string) => (v != null && v !== "" && isFinite(Number(v)) ? Number(v) : undefined);

export function buildJobWhere(f: JobFilters): SQL | undefined {
  const c: (SQL | undefined)[] = [];
  // "İ" (Turkish dotted capital I) matches "i", as it did in PGlite, whatever the server's locale.
  const like = (v: string) => `%${v.replace(/İ/g, "i").replace(/[%_]/g, "\\$&")}%`;
  if (f.q) c.push(or(ilike(j.title, like(f.q)), ilike(j.companyName, like(f.q)), ilike(j.description, like(f.q))));
  if (f.title) c.push(ilike(j.title, like(f.title)));
  if (f.company) c.push(ilike(j.companyName, like(f.company)));
  if (f.companyId) c.push(eq(j.companyId, Number(f.companyId)));
  if (f.industry) c.push(or(ilike(j.industry, like(f.industry)), sql`exists (select 1 from companies c where c.id = ${j.companyId} and c.industry ilike ${like(f.industry)})`));
  if (f.location) {
    if (f.location.toLowerCase() === "remote") c.push(eq(j.workMode, "remote"));
    else c.push(or(ilike(j.city, like(f.location)), ilike(j.locationRaw, like(f.location))));
  }
  // International remote roles store their region (e.g. "Worldwide", "APAC") as the country.
  if (f.region === "india") c.push(eq(j.country, "India"));
  else if (f.region === "international") c.push(ne(j.country, "India"));
  if (f.mode) {
    const modes = f.mode.split(",").filter(Boolean);
    if (modes.length) c.push(inArray(j.workMode, modes));
  }
  const minLpa = num(f.minLpa) ?? (num(f.minMonthly) != null ? (num(f.minMonthly)! * 12) / 1e5 : undefined);
  const maxLpa = num(f.maxLpa) ?? (num(f.maxMonthly) != null ? (num(f.maxMonthly)! * 12) / 1e5 : undefined);
  if (minLpa != null) c.push(gte(j.salaryMaxLpa, minLpa));
  if (maxLpa != null) c.push(lte(sql`coalesce(${j.salaryMinLpa}, ${j.salaryMaxLpa})`, maxLpa));
  if (num(f.expMax) != null) c.push(or(isNull(j.experienceMin), lte(j.experienceMin, num(f.expMax)!)));
  if (num(f.expMin) != null) c.push(or(isNull(j.experienceMax), gte(j.experienceMax, num(f.expMin)!)));
  if (f.type) c.push(inArray(j.employmentType, f.type.split(",")));
  if (f.posted != null && f.posted !== "") {
    const days = Number(f.posted);
    if (days === 0) c.push(sql`(${postedOrDiscovered} + ${IST})::date = (now() + ${IST})::date`);
    // An ISO string with an explicit cast, not a Date: the left side is an expression, not a column, so drizzle
    // can't convert a Date for us, and postgres-js (unlike PGlite) refuses to send a raw Date object.
    else c.push(sql`${postedOrDiscovered} >= ${new Date(Date.now() - days * 86400000).toISOString()}::timestamptz`);
  }
  if (f.source) c.push(eq(j.sourceKey, f.source));
  if (num(f.minScore) != null) c.push(gte(m.score, num(f.minScore)!));
  if (f.seniority) c.push(inArray(j.seniority, f.seniority.split(",")));
  if (f.education) c.push(ilike(j.education, like(f.education)));
  if (f.category) c.push(eq(j.categoryKey, f.category));
  if (f.salaryType) c.push(eq(j.salaryType, f.salaryType));
  const status = f.status || "open";
  if (status !== "all") c.push(eq(j.status, status));
  switch (f.view) {
    case "saved":
      c.push(sql`exists (select 1 from saved_jobs s where s.job_id = ${j.id})`);
      break;
    case "rejected":
      c.push(eq(j.userStatus, "rejected"));
      break;
    case "applied":
      c.push(eq(j.userStatus, "applied"));
      break;
    case "new":
      c.push(eq(j.userStatus, "new"));
      break;
    case "all":
      break;
    default:
      c.push(ne(j.userStatus, "rejected"));
  }
  const parts = c.filter(Boolean) as SQL[];
  return parts.length ? and(...parts) : undefined;
}

/** "Most relevant": match score with a freshness decay (−1 point per 2 days since posting, max −20). */
export const relevanceExpr = sql<number>`coalesce(${m.score}, 0) - least(20, extract(epoch from (now() - ${postedOrDiscovered})) / 172800)`;

// Jobs with equal sort values come in job-number order (as they mostly did when stored in PGlite), so
// a job never moves between pages or shows on two of them.
function orderFor(sort?: string) {
  switch (sort) {
    case "salary":
      return [sql`${j.salaryMaxLpa} desc nulls last`, desc(m.score), asc(j.id)];
    case "newest":
      return [desc(postedOrDiscovered), asc(j.id)];
    case "company":
      return [asc(byteOrder(j.companyName)), desc(m.score), asc(j.id)];
    case "match":
      return [sql`${m.score} desc nulls last`, desc(postedOrDiscovered), asc(j.id)];
    default:
      return [desc(relevanceExpr), desc(postedOrDiscovered), asc(j.id)];
  }
}

export const jobListColumns = {
  id: j.id,
  title: j.title,
  companyName: j.companyName,
  companyId: j.companyId,
  companyLogoUrl: j.companyLogoUrl,
  city: j.city,
  locationRaw: j.locationRaw,
  country: j.country,
  workMode: j.workMode,
  employmentType: j.employmentType,
  salaryMinLpa: j.salaryMinLpa,
  salaryMaxLpa: j.salaryMaxLpa,
  salaryType: j.salaryType,
  experienceMin: j.experienceMin,
  experienceMax: j.experienceMax,
  sourceName: j.sourceName,
  sourceKey: j.sourceKey,
  sourceUrl: j.sourceUrl,
  postedAt: j.postedAt,
  discoveredAt: j.discoveredAt,
  status: j.status,
  userStatus: j.userStatus,
  categoryKey: j.categoryKey,
  seniority: j.seniority,
  score: m.score,
  label: m.label,
  method: m.method,
  recommendation: m.recommendation,
  saved: sql<boolean>`exists (select 1 from saved_jobs s where s.job_id = ${j.id})`,
};

export type JobListRow = {
  id: number;
  title: string;
  companyName: string;
  companyId: number | null;
  companyLogoUrl: string | null;
  city: string | null;
  locationRaw: string | null;
  country: string | null;
  workMode: string;
  employmentType: string;
  salaryMinLpa: number | null;
  salaryMaxLpa: number | null;
  salaryType: string;
  experienceMin: number | null;
  experienceMax: number | null;
  sourceName: string;
  sourceKey: string;
  sourceUrl: string;
  postedAt: Date | null;
  discoveredAt: Date;
  status: string;
  userStatus: string;
  categoryKey: string | null;
  seniority: string | null;
  score: number | null;
  label: string | null;
  method: string | null;
  recommendation: string | null;
  saved: boolean;
};

export async function searchJobs(f: JobFilters) {
  const db = await getDb();
  const pageSize = Math.min(100, Math.max(10, num(f.pageSize) ?? 25));
  const page = Math.max(1, num(f.page) ?? 1);
  const where = buildJobWhere(f);
  const [rows, [{ total }]] = await Promise.all([
    db
      .select(jobListColumns)
      .from(j)
      .leftJoin(m, eq(m.jobId, j.id))
      .where(where)
      .orderBy(...orderFor(f.sort))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ total: sql<number>`count(*)::int` }).from(j).leftJoin(m, eq(m.jobId, j.id)).where(where),
  ]);
  return { rows: rows as unknown as JobListRow[], total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)) };
}

/* -------------------------------- Dashboard -------------------------------- */

export async function dashboardKpis() {
  const db = await getDb();
  const [r] = await db
    .select({
      total: sql<number>`count(*)::int`,
      today: sql<number>`count(*) filter (where (${j.discoveredAt} + ${IST})::date = (now() + ${IST})::date)::int`,
      week: sql<number>`count(*) filter (where ${j.discoveredAt} >= now() - interval '7 days')::int`,
      highMatch: sql<number>`count(*) filter (where ${m.score} >= 70 and ${j.status} = 'open' and ${j.userStatus} <> 'rejected')::int`,
      excellent: sql<number>`count(*) filter (where ${m.score} >= 85 and ${j.status} = 'open' and ${j.userStatus} <> 'rejected')::int`,
      above10: sql<number>`count(*) filter (where ${j.salaryMaxLpa} >= 10 and ${j.status} = 'open')::int`,
      remote: sql<number>`count(*) filter (where ${j.workMode} = 'remote' and ${j.status} = 'open')::int`,
    })
    .from(j)
    .leftJoin(m, eq(m.jobId, j.id));
  const [a] = await db
    .select({
      submitted: sql<number>`count(*) filter (where ${schema.applications.appliedAt} is not null or ${inArray(schema.applications.stage, SUBMITTED_STAGES)})::int`,
      offers: sql<number>`count(*) filter (where ${schema.applications.stage} = 'offer')::int`,
    })
    .from(schema.applications);
  const [i] = await db
    .select({ upcoming: sql<number>`count(*)::int` })
    .from(schema.interviews)
    .where(and(gte(schema.interviews.scheduledAt, new Date()), sql`coalesce(${schema.interviews.outcome}, 'pending') = 'pending'`));
  return { ...r, ...a, interviews: i.upcoming };
}

export async function jobsPerDay(days = 30) {
  const db = await getDb();
  const rows = await db
    .select({ day: sql<string>`to_char((${j.discoveredAt} + ${IST})::date, 'YYYY-MM-DD')`, count: sql<number>`count(*)::int` })
    .from(j)
    .where(gte(j.discoveredAt, new Date(Date.now() - days * 86400000)))
    .groupBy(sql`1`)
    .orderBy(sql`1`);
  const map = new Map(rows.map((r) => [r.day, r.count]));
  const out: { day: string; count: number }[] = [];
  for (let d = days - 1; d >= 0; d--) {
    const dt = new Date(Date.now() + 330 * 60000 - d * 86400000).toISOString().slice(0, 10);
    out.push({ day: dt, count: map.get(dt) ?? 0 });
  }
  return out;
}

export async function distribution(kind: "salary" | "location" | "industry" | "mode" | "experience" | "source" | "score" | "category") {
  const db = await getDb();
  const open = eq(j.status, "open");
  let key: SQL;
  switch (kind) {
    case "salary":
      key = sql`case when ${j.salaryMaxLpa} is null then 'undisclosed'
        when ${j.salaryMaxLpa} < 6 then 'lt6' when ${j.salaryMaxLpa} < 8 then '6-8' when ${j.salaryMaxLpa} < 10 then '8-10'
        when ${j.salaryMaxLpa} < 12 then '10-12' when ${j.salaryMaxLpa} < 15 then '12-15' when ${j.salaryMaxLpa} < 20 then '15-20'
        when ${j.salaryMaxLpa} < 25 then '20-25' else '25+' end`;
      break;
    case "location":
      key = sql`case when ${j.country} <> 'India' then 'International remote' when ${j.workMode} = 'remote' then 'Remote' else coalesce(${j.city}, 'Unspecified') end`;
      break;
    case "industry":
      key = sql`coalesce(nullif(${j.industry}, ''), (select c.industry from companies c where c.id = ${j.companyId}), 'Unclassified')`;
      break;
    case "mode":
      key = sql`${j.workMode}`;
      break;
    case "experience":
      key = sql`case when ${j.experienceMin} is null then 'Not stated' when ${j.experienceMin} < 3 then '0–2 yrs'
        when ${j.experienceMin} < 6 then '3–5 yrs' when ${j.experienceMin} < 9 then '6–8 yrs' when ${j.experienceMin} < 13 then '9–12 yrs' else '13+ yrs' end`;
      break;
    case "source":
      key = sql`${j.sourceName}`;
      break;
    case "category":
      key = sql`coalesce(${j.categoryKey}, 'uncategorised')`;
      break;
    case "score":
      key = sql`case when ${m.score} is null then 'Not scored' when ${m.score} >= 85 then 'Excellent (85+)' when ${m.score} >= 70 then 'Good (70–84)'
        when ${m.score} >= 50 then 'Moderate (50–69)' else 'Low (<50)' end`;
      break;
  }
  const rows = await db
    .select({ key: sql<string>`${key}`, count: sql<number>`count(*)::int` })
    .from(j)
    .leftJoin(m, eq(m.jobId, j.id))
    .where(kind === "source" ? undefined : open)
    .groupBy(sql`1`)
    .orderBy(sql`2 desc`);
  return rows;
}

/** Applications submitted per IST week (Monday start) for the last `weeks` weeks, zero-filled. */
export async function applicationsPerWeek(weeks = 12) {
  const db = await getDb();
  const a = schema.applications;
  const rows = await db
    // IST is a fixed +05:30 offset; computing from UTC avoids depending on the database's timezone data.
    .select({ week: sql<string>`to_char(date_trunc('week', (${a.appliedAt} at time zone 'UTC') + interval '330 minutes'), 'YYYY-MM-DD')`, n: sql<number>`count(*)::int` })
    .from(a)
    .where(gte(a.appliedAt, new Date(Date.now() - (weeks * 7 + 7) * 86400000)))
    .groupBy(sql`1`);
  const nowIst = new Date(Date.now() + 330 * 60000);
  const monday = Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth(), nowIst.getUTCDate() - ((nowIst.getUTCDay() + 6) % 7));
  const out: { label: string; value: number }[] = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const d = new Date(monday - i * 7 * 86400000).toISOString().slice(0, 10);
    out.push({ label: d, value: rows.find((r) => r.week === d)?.n ?? 0 });
  }
  return out;
}

/** Funnel: how far each application has progressed (furthest stage ever reached, from the stage history). */
export async function applicationFunnel() {
  const db = await getDb();
  const apps = await db.select({ id: schema.applications.id, stage: schema.applications.stage, appliedAt: schema.applications.appliedAt }).from(schema.applications);
  const events = await db.select({ a: schema.applicationEvents.applicationId, s: schema.applicationEvents.toStage }).from(schema.applicationEvents);
  const furthest = new Map<number, number>();
  const bump = (id: number, stage: string) => {
    if (stage === "rejected" || stage === "on_hold") return;
    furthest.set(id, Math.max(furthest.get(id) ?? 0, STAGE_ORDER[stage] ?? 0));
  };
  for (const a of apps) {
    bump(a.id, a.stage);
    if (a.appliedAt) bump(a.id, "applied");
  }
  for (const e of events) bump(e.a, e.s);
  const reached = (stage: string) => [...furthest.values()].filter((v) => v >= STAGE_ORDER[stage]).length;
  const [{ saved }] = await db.select({ saved: sql<number>`count(*)::int` }).from(schema.savedJobs);
  const [{ discovered }] = await db.select({ discovered: sql<number>`count(*)::int` }).from(j);
  return [
    { stage: "Discovered", count: discovered },
    { stage: "Saved / Tracked", count: Math.max(saved, apps.length) },
    { stage: "Applied", count: reached("applied") },
    { stage: "Screening", count: reached("hr_screening") },
    { stage: "Interview", count: reached(INTERVIEW_STAGES[0]) },
    { stage: "Offer", count: reached("offer") },
  ];
}

export async function recentOpportunities(limit = 10) {
  const db = await getDb();
  const rows = await db
    .select(jobListColumns)
    .from(j)
    .innerJoin(m, eq(m.jobId, j.id))
    .where(and(eq(j.status, "open"), ne(j.userStatus, "rejected"), gte(j.discoveredAt, new Date(Date.now() - 21 * 86400000))))
    .orderBy(desc(relevanceExpr))
    .limit(limit);
  return rows as unknown as JobListRow[];
}

export async function filterOptions() {
  const db = await getDb();
  // SELECT DISTINCT may only sort by what it selects, so the byte-order expressions are selected too.
  const sourceName = byteOrder(j.sourceName).mapWith(j.sourceName);
  const city = byteOrder(j.city).mapWith(j.city);
  const [sources, cities, industries] = await Promise.all([
    db.selectDistinct({ key: j.sourceKey, name: sourceName }).from(j).orderBy(sourceName),
    db.selectDistinct({ city }).from(j).where(sql`${j.city} is not null`).orderBy(city),
    db.selectDistinct({ industry: schema.companies.industry }).from(schema.companies).where(sql`${schema.companies.industry} is not null`),
  ]);
  const uniqSources = Array.from(new Map(sources.map((s) => [s.key, s])).values());
  return {
    sources: uniqSources,
    cities: cities.map((c) => c.city!).filter(Boolean),
    industries: industries.map((i) => i.industry!).filter(Boolean).sort(),
  };
}
