import "server-only";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { Job, NewJob } from "@/db/schema";
import {
  detectEducation,
  detectEmploymentType,
  detectSeniority,
  detectWorkMode,
  extractResponsibilities,
  openRemoteRegion,
  parseExperience,
  parseLocation,
} from "@/lib/parse/job-fields";
import { canonicalUrl, jobFingerprint, normalizeCompany } from "@/lib/parse/normalize";
import { parseSalary } from "@/lib/parse/salary";
import { skillsInText } from "@/lib/matching/vocab";
import { loadMatchContext, rulesFor, type MatchContext } from "@/lib/matching";
import type { RawJob } from "@/lib/sources/types";

function normEmployment(v: string): string {
  const t = v.toLowerCase();
  if (/intern/.test(t)) return "internship";
  if (/contract|temporary|freelance/.test(t)) return "contract";
  if (/part/.test(t)) return "part-time";
  if (/full|permanent/.test(t)) return "full-time";
  return "unknown";
}

const SALARY_SNIPPET = /(?:ctc|salary|package|compensation|pay|remuneration|stipend)[^\n.]{0,80}/i;

/**
 * Where a job can be done from, as stored in jobs.country: "India" for roles in India (including India-only remote
 * roles), otherwise the region of an international remote role open to applicants in India ("Worldwide", "APAC",
 * "India, Philippines", …). Roles abroad that someone in India cannot take are rejected.
 */
function placeOf(r: RawJob, loc: ReturnType<typeof parseLocation>, workMode: string): { country: string; international: boolean } | { rejected: string } {
  if (r.openToIndia === true) {
    const region = r.region || openRemoteRegion(r.locationRaw, "remote") || (loc.country === "India" ? "India" : "Worldwide");
    return region === "India" ? { country: "India", international: false } : { country: region, international: true };
  }
  if (loc.country === "India" || (loc.isIndia && r.openToIndia !== false)) return { country: "India", international: false };
  const region = openRemoteRegion(r.locationRaw, workMode);
  if (!region) return { rejected: r.openToIndia === false ? "not open to applicants in India" : "outside India" };
  return region === "India" ? { country: "India", international: false } : { country: region, international: true };
}

export function normalizeRawJob(
  r: RawJob,
  sourceKey: string,
  sourceName: string,
  opts: { internationalRemote?: boolean } = {},
): NewJob | { rejected: string } {
  const title = (r.title ?? "").replace(/\s+/g, " ").trim();
  if (!title) return { rejected: "missing title" };
  if (!r.sourceUrl || !/^https?:\/\//i.test(r.sourceUrl)) return { rejected: "missing source URL" };
  const description = (r.description ?? "").trim();
  const loc = parseLocation(r.locationRaw);
  let workMode = (r.workModeHint as NewJob["workMode"]) || detectWorkMode(r.locationRaw, title, description.slice(0, 3000));
  const place = placeOf(r, loc, workMode);
  if ("rejected" in place) return place;
  if (place.international) {
    if (opts.internationalRemote === false) return { rejected: "international remote jobs turned off" };
    workMode = "remote";
  }

  let salaryMinLpa = r.salaryMinLpa ?? null;
  let salaryMaxLpa = r.salaryMaxLpa ?? null;
  let salaryRaw = r.salaryText ?? null;
  if (salaryMaxLpa == null && r.salaryText) {
    const p = parseSalary(r.salaryText);
    salaryMinLpa = p.minLpa;
    salaryMaxLpa = p.maxLpa;
  }
  // Rupee figures quoted in the ad text; not for roles abroad, whose pay is in another currency.
  if (salaryMaxLpa == null && description && !place.international) {
    const m = description.match(SALARY_SNIPPET);
    if (m && /₹|inr|rs\.?|lpa|lakh|lac|per month/i.test(m[0])) {
      const p = parseSalary(m[0]);
      if (p.maxLpa != null) {
        salaryMinLpa = p.minLpa;
        salaryMaxLpa = p.maxLpa;
        salaryRaw = m[0].trim();
      }
    }
  }
  const salaryType = salaryMaxLpa == null ? "undisclosed" : r.salaryIsEstimated ? "estimated" : "advertised";
  if (salaryMinLpa != null && salaryMaxLpa != null && salaryMinLpa > salaryMaxLpa) [salaryMinLpa, salaryMaxLpa] = [salaryMaxLpa, salaryMinLpa];

  const exp = parseExperience(r.experienceText ?? `${title}\n${description}`);
  const employmentType = r.employmentType ? normEmployment(r.employmentType) : detectEmploymentType(title, description.slice(0, 2000));
  const companyName = (r.companyName ?? "").trim() || "Unknown company";
  const sourceUrl = canonicalUrl(r.sourceUrl);

  return {
    sourceKey,
    sourceName,
    sourceUrl,
    // Kept exactly as the source gave it: some boards require their apply link to be used unchanged.
    applyUrl: r.applyUrl?.trim() || null,
    externalId: r.externalId ?? null,
    fingerprint: jobFingerprint(companyName, title, loc.city ?? workMode),
    title,
    companyId: r.companyId ?? null,
    companyName,
    companyLogoUrl: r.companyLogoUrl ?? null,
    locationRaw: r.locationRaw ?? null,
    city: place.international ? null : loc.city,
    state: place.international ? null : loc.state,
    country: place.country,
    workMode,
    employmentType,
    salaryMinLpa,
    salaryMaxLpa,
    salaryType,
    salaryRaw,
    experienceMin: exp.min,
    experienceMax: exp.max,
    description,
    skills: r.skills?.length ? r.skills : skillsInText(`${title}\n${description}`),
    responsibilities: r.responsibilities?.length ? r.responsibilities : extractResponsibilities(description),
    education: r.education ?? detectEducation(description),
    seniority: detectSeniority(title),
    industry: r.industry ?? null,
    postedAt: r.postedAt ?? null,
    deadlineAt: r.deadlineAt ?? null,
    raw: r.raw ?? null,
  };
}

export type IngestStats = {
  fetched: number;
  newIds: number[];
  updated: number;
  duplicates: number;
  filtered: number;
  rejected: number;
  rejectReasons: Record<string, number>;
};

/** Find or create a company row for a job, so every employer appears in Company Intelligence. */
/** Set each job's companyId from the companies on file; with create (the default), add the missing companies. */
async function resolveCompanyIds(jobs: NewJob[], { create = true }: { create?: boolean } = {}) {
  const db = await getDb();
  const names = Array.from(new Set(jobs.filter((j) => !j.companyId && j.companyName !== "Unknown company").map((j) => j.companyName)));
  if (!names.length) return;
  const norms = names.map(normalizeCompany).filter(Boolean);
  const existing = norms.length
    ? await db.select({ id: schema.companies.id, n: schema.companies.normalizedName }).from(schema.companies).where(inArray(schema.companies.normalizedName, norms))
    : [];
  const map = new Map(existing.map((e) => [e.n, e.id]));
  for (const name of names) {
    const n = normalizeCompany(name);
    if (!n || map.has(n) || !create) continue;
    const [row] = await db
      .insert(schema.companies)
      .values({ name, normalizedName: n })
      .onConflictDoUpdate({ target: schema.companies.normalizedName, set: { updatedAt: new Date() } })
      .returning({ id: schema.companies.id });
    map.set(n, row.id);
  }
  for (const j of jobs) if (!j.companyId) j.companyId = map.get(normalizeCompany(j.companyName)) ?? null;
}

/** The relevance filter: a job is stored only if its rule score reaches your "minimum score to keep". */
function relevantEnough(job: NewJob, ctx: MatchContext): boolean {
  return ctx.prefs.minScoreToKeep <= 0 || rulesFor({ ...job, id: 0 } as unknown as Job, ctx).score >= ctx.prefs.minScoreToKeep;
}

/**
 * Whether ingestJobs would store this posting as it stands, before duplicate checks. Company boards ask this of a
 * listing (title and location, before its full ad is read), so every role the scan stores has its full ad.
 */
export function passesRelevanceFilter(r: RawJob, sourceKey: string, sourceName: string, ctx: MatchContext): boolean {
  const n = normalizeRawJob(r, sourceKey, sourceName, { internationalRemote: ctx.prefs.internationalRemote });
  if ("rejected" in n || n.employmentType === "internship") return false;
  return relevantEnough(n, ctx);
}

/**
 * Normalize, filter, de-duplicate and store raw jobs.
 * Duplicate rules: same canonical URL (update in place), or same company+title+city fingerprint
 * seen in the last 90 days from any source (counted as a duplicate, not stored again).
 */
export async function ingestJobs(
  raw: RawJob[],
  sourceKey: string,
  sourceName: string,
  opts: { ctx?: MatchContext; skipRelevanceFilter?: boolean } = {},
): Promise<IngestStats> {
  const db = await getDb();
  const ctx = opts.ctx ?? (await loadMatchContext());
  const stats: IngestStats = { fetched: raw.length, newIds: [], updated: 0, duplicates: 0, filtered: 0, rejected: 0, rejectReasons: {} };

  const seenUrl = new Set<string>();
  const seenFp = new Set<string>();
  const candidates: NewJob[] = [];
  for (const r of raw) {
    const n = normalizeRawJob(r, sourceKey, sourceName, { internationalRemote: ctx.prefs.internationalRemote });
    if ("rejected" in n) {
      stats.rejected++;
      stats.rejectReasons[n.rejected] = (stats.rejectReasons[n.rejected] ?? 0) + 1;
      continue;
    }
    if (seenUrl.has(n.sourceUrl) || seenFp.has(n.fingerprint)) {
      stats.duplicates++;
      continue;
    }
    seenUrl.add(n.sourceUrl);
    seenFp.add(n.fingerprint);
    if (n.employmentType === "internship") {
      stats.filtered++;
      continue;
    }
    candidates.push(n);
  }
  if (!candidates.length) return stats;

  const urls = candidates.map((c) => c.sourceUrl);
  const fps = candidates.map((c) => c.fingerprint);
  const byUrl = new Map(
    (await db.select({ id: schema.jobs.id, url: schema.jobs.sourceUrl, d: schema.jobs.description }).from(schema.jobs).where(inArray(schema.jobs.sourceUrl, urls))).map(
      (r) => [r.url, r],
    ),
  );
  const since = new Date(Date.now() - 90 * 86400000);
  const byFp = new Map(
    (
      await db
        .select({ id: schema.jobs.id, fp: schema.jobs.fingerprint })
        .from(schema.jobs)
        .where(and(inArray(schema.jobs.fingerprint, fps), gte(schema.jobs.discoveredAt, since)))
    ).map((r) => [r.fp, r.id]),
  );

  const now = new Date();
  const toInsert: NewJob[] = [];
  for (const c of candidates) {
    const existing = byUrl.get(c.sourceUrl);
    if (existing) {
      await db
        .update(schema.jobs)
        .set({
          lastSeenAt: now,
          status: "open",
          updatedAt: now,
          // Keep the richer description and any newly disclosed salary.
          ...(c.description && c.description.length > (existing.d?.length ?? 0) ? { description: c.description } : {}),
          ...(c.salaryMaxLpa != null
            ? { salaryMinLpa: c.salaryMinLpa, salaryMaxLpa: c.salaryMaxLpa, salaryType: c.salaryType, salaryRaw: c.salaryRaw }
            : {}),
        })
        .where(eq(schema.jobs.id, existing.id));
      stats.updated++;
      continue;
    }
    const dupId = byFp.get(c.fingerprint);
    if (dupId) {
      await db.update(schema.jobs).set({ lastSeenAt: now }).where(eq(schema.jobs.id, dupId));
      stats.duplicates++;
      continue;
    }
    toInsert.push(c);
  }

  // Link jobs to companies already on file (their industry and preferred flag count in the relevance score), then
  // create company records only for the employers of jobs that are kept.
  await resolveCompanyIds(toInsert, { create: false });
  const keep: NewJob[] = [];
  for (const c of toInsert) {
    if (!opts.skipRelevanceFilter && !relevantEnough(c, ctx)) {
      stats.filtered++;
      continue;
    }
    keep.push(c);
  }
  await resolveCompanyIds(keep);

  for (const c of keep) {
    const [row] = await db
      .insert(schema.jobs)
      .values({ ...c, discoveredAt: now, lastSeenAt: now })
      .onConflictDoNothing({ target: schema.jobs.sourceUrl })
      .returning({ id: schema.jobs.id });
    if (row) stats.newIds.push(row.id);
    else stats.duplicates++;
  }
  return stats;
}

/** Mark company-board jobs that disappeared from the board as closed. */
export async function closeMissingCompanyJobs(companyId: number, seenUrls: string[]) {
  const db = await getDb();
  const seen = seenUrls.map(canonicalUrl);
  const open = await db
    .select({ id: schema.jobs.id, url: schema.jobs.sourceUrl })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.companyId, companyId), eq(schema.jobs.sourceKey, "company_boards"), eq(schema.jobs.status, "open")));
  const gone = open.filter((o) => !seen.includes(o.url)).map((o) => o.id);
  if (gone.length) {
    await db.update(schema.jobs).set({ status: "closed", statusCheckedAt: new Date(), updatedAt: new Date() }).where(inArray(schema.jobs.id, gone));
  }
  return gone.length;
}

export async function jobsMissingMatches(limit = 500): Promise<number[]> {
  const db = await getDb();
  const rows = await db
    .select({ id: schema.jobs.id })
    .from(schema.jobs)
    .leftJoin(schema.jobMatches, eq(schema.jobMatches.jobId, schema.jobs.id))
    .where(sql`${schema.jobMatches.id} is null`)
    .limit(limit);
  return rows.map((r) => r.id);
}
