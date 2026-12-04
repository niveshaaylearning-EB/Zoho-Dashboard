import "server-only";
import type { Company } from "@/db/schema";
import { foreignSalaryToLpa } from "@/lib/fx";
import { htmlToText, parseDate } from "@/lib/parse/normalize";
import { fetchJson, politeFetch, robotsAllowed } from "./http";
import { extractJobPostings, rawJobFromJsonLd } from "./jsonld";
import type { RawJob } from "./types";
import { FOREIGN_LANGUAGE_TITLE, OFF_PROFILE_TITLE, OTHER_FUNCTION_TITLE, RELEVANT_TITLE } from "@/lib/matching/vocab";
import { detectWorkMode, openRemoteRegion, parseLocation } from "@/lib/parse/job-fields";

export const ATS_TYPES = [
  { key: "greenhouse", label: "Greenhouse", hint: "Board token from boards.greenhouse.io/<token>" },
  { key: "lever", label: "Lever", hint: "Company slug from jobs.lever.co/<slug>" },
  { key: "ashby", label: "Ashby", hint: "Board name from jobs.ashbyhq.com/<name>" },
  { key: "smartrecruiters", label: "SmartRecruiters", hint: "Company id from jobs.smartrecruiters.com/<id>" },
  {
    key: "oracle",
    label: "Oracle Recruiting Cloud",
    hint: "Uses the Careers URL of the public career site: https://<host>/hcmUI/CandidateExperience/en/sites/<site>",
  },
  { key: "careerpage", label: "Career page (schema.org)", hint: "Uses the Careers URL; reads JobPosting structured data" },
] as const;

type BoardCompany = Pick<Company, "id" | "name" | "atsType" | "atsSlug" | "careersUrl"> & { isInternational?: boolean | null };

export type BoardOptions = {
  /** Search terms for boards too large to read in full (Oracle): normally a few of your target titles. */
  keywords?: string[];
  /** Source URLs already stored, so their full job ads are not downloaded again. */
  knownUrls?: Set<string>;
  /** Read the list of postings only, downloading no full ads (used to test a careers source). */
  listOnly?: boolean;
  /**
   * Time (ms since epoch) after which no new full-ad download starts. The new roles not yet read wait for the next scan,
   * so a slow careers site costs this scan a few ads instead of the whole board.
   */
  detailDeadline?: number;
  /**
   * Whether the scan would store a posting judged on its listing alone (the scan passes its relevance filter). Such a
   * role gets its full ad first, so no role is stored without one. Titles in your field get theirs either way, since
   * the ad can lift their score.
   */
  wouldKeep?: (listing: RawJob) => boolean;
};

/**
 * complete: the board returned every open role, so roles missing from it have closed.
 * deferred: new roles left for the next scan, unread, because this scan's budget or time for full-ad downloads ran out.
 */
export type BoardResult = { jobs: RawJob[]; complete: boolean; deferred?: number };

/** A title in your field: worth its full ad even when the listing alone would not be kept, since the ad can lift the score. */
const worthDetail = (title: string) =>
  RELEVANT_TITLE.test(title) && !OFF_PROFILE_TITLE.test(title) && !OTHER_FUNCTION_TITLE.test(title) && !FOREIGN_LANGUAGE_TITLE.test(title);

/**
 * Whether a posting could be kept at all: always for an Indian employer; for an international one only when it is
 * in India or remote and open to applicants in India (see markIndiaEligibility). Used to skip downloading full ads
 * for roles that would be dropped anyway.
 */
function couldBeKept(c: BoardCompany, locationRaw: string | null | undefined, title: string, workModeHint: string | null | undefined) {
  if (!c.isInternational) return true;
  if (parseLocation(locationRaw).country === "India") return true;
  return Boolean(openRemoteRegion(locationRaw, workModeHint ?? detectWorkMode(locationRaw, title)));
}

/** A new posting whose full ad this scan should read: one that could be kept and is in your field or would be stored. */
const wantsAd = (c: BoardCompany, listing: RawJob, opts: BoardOptions) =>
  !opts.listOnly &&
  !opts.knownUrls?.has(listing.sourceUrl) &&
  couldBeKept(c, listing.locationRaw, listing.title, listing.workModeHint) &&
  (worthDetail(listing.title) || Boolean(opts.wouldKeep?.(listing)));

/** Whether this scan may still start a full-ad download, given the downloads so far and the per-scan budget. */
const canDownload = (downloaded: number, budget: number, opts: BoardOptions) =>
  downloaded < budget && Date.now() < (opts.detailDeadline ?? Infinity);

/* -------------------------------- Greenhouse -------------------------------- */
type GhJob = {
  id: number;
  title: string;
  absolute_url: string;
  updated_at?: string;
  first_published?: string;
  location?: { name?: string };
  content?: string;
  company_name?: string;
};
async function greenhouse(c: BoardCompany): Promise<RawJob[]> {
  const data = await fetchJson<{ jobs: GhJob[] }>(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(c.atsSlug!)}/jobs?content=true`);
  return (data.jobs ?? []).map((j) => ({
    externalId: `gh:${j.id}`,
    title: j.title,
    companyName: c.name,
    companyId: c.id,
    locationRaw: j.location?.name ?? null,
    description: htmlToText(j.content ?? ""),
    sourceUrl: j.absolute_url,
    applyUrl: j.absolute_url,
    postedAt: parseDate(j.first_published ?? j.updated_at),
    raw: { ats: "greenhouse", id: j.id },
  }));
}

/* ----------------------------------- Lever ----------------------------------- */
type LeverPosting = {
  id: string;
  text: string;
  hostedUrl: string;
  applyUrl?: string;
  createdAt?: number;
  workplaceType?: string;
  categories?: { location?: string; commitment?: string; team?: string; allLocations?: string[] };
  // Some postings carry their ad only as HTML: the plain-text fields are then empty.
  description?: string;
  descriptionPlain?: string;
  additional?: string;
  additionalPlain?: string;
  lists?: { text: string; content: string }[];
  salaryRange?: { min?: number; max?: number; currency?: string; interval?: string };
};
async function lever(c: BoardCompany): Promise<RawJob[]> {
  const base = process.env.LEVER_API_BASE || "https://api.lever.co";
  const data = await fetchJson<LeverPosting[]>(`${base}/v0/postings/${encodeURIComponent(c.atsSlug!)}?mode=json`);
  const out: RawJob[] = [];
  for (const p of data ?? []) {
    const lists = (p.lists ?? []).map((l) => `${l.text}\n${htmlToText(l.content)}`).join("\n\n");
    const resp = (p.lists ?? []).find((l) => /responsib|what you/i.test(l.text));
    const sr = p.salaryRange;
    const currency = (sr?.currency ?? "INR").toUpperCase();
    let salary: Pick<RawJob, "salaryText" | "salaryMinLpa" | "salaryMaxLpa"> = { salaryText: null };
    if (sr && (sr.min || sr.max)) {
      if (currency === "INR") salary = { salaryText: `₹${sr.min ?? ""} - ₹${sr.max ?? ""} ${/month/i.test(sr.interval ?? "") ? "a month" : "a year"}` };
      else {
        // Converted at the ECB reference rate; the original figure and the rate stay in the salary text.
        const period = /month/i.test(sr.interval ?? "") ? "month" : /hour/i.test(sr.interval ?? "") ? "hour" : /year|annual/i.test(sr.interval ?? "") ? "year" : "other";
        const conv = await foreignSalaryToLpa({ currency, min: sr.min, max: sr.max, period });
        if (conv) salary = { salaryText: conv.text, salaryMinLpa: conv.minLpa, salaryMaxLpa: conv.maxLpa };
      }
    }
    out.push({
      externalId: `lever:${p.id}`,
      title: p.text,
      companyName: c.name,
      companyId: c.id,
      locationRaw: [p.categories?.location, ...(p.categories?.allLocations ?? [])].filter(Boolean).join(" | ") || null,
      description: [p.descriptionPlain || htmlToText(p.description ?? ""), lists, p.additionalPlain || htmlToText(p.additional ?? "")].filter(Boolean).join("\n\n"),
      responsibilities: resp ? htmlToText(resp.content).split("\n").map((s) => s.replace(/^•\s*/, "")).filter(Boolean) : [],
      sourceUrl: p.hostedUrl,
      applyUrl: p.applyUrl ?? p.hostedUrl,
      postedAt: parseDate(p.createdAt),
      employmentType: p.categories?.commitment ?? null,
      workModeHint: p.workplaceType && p.workplaceType !== "unspecified" ? (p.workplaceType === "onsite" ? "office" : p.workplaceType) : null,
      ...salary,
      raw: { ats: "lever", id: p.id, team: p.categories?.team },
    });
  }
  return out;
}

/* ----------------------------------- Ashby ----------------------------------- */
type AshbyJob = {
  id?: string;
  title: string;
  location?: string;
  secondaryLocations?: { location?: string }[];
  employmentType?: string;
  isRemote?: boolean;
  workplaceType?: string;
  descriptionPlain?: string;
  descriptionHtml?: string;
  publishedAt?: string;
  jobUrl: string;
  applyUrl?: string;
  compensation?: { compensationTierSummary?: string; scrapeableCompensationSalarySummary?: string };
};
async function ashby(c: BoardCompany): Promise<RawJob[]> {
  const data = await fetchJson<{ jobs: AshbyJob[] }>(
    `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(c.atsSlug!)}?includeCompensation=true`,
  );
  return (data.jobs ?? []).map((j) => ({
    externalId: `ashby:${j.id ?? j.jobUrl}`,
    title: j.title,
    companyName: c.name,
    companyId: c.id,
    locationRaw: [j.location, ...(j.secondaryLocations ?? []).map((s) => s.location)].filter(Boolean).join(" | ") || null,
    description: j.descriptionPlain || htmlToText(j.descriptionHtml ?? ""), // the plain text can be empty when the HTML is not
    sourceUrl: j.jobUrl,
    applyUrl: j.applyUrl ?? j.jobUrl,
    postedAt: parseDate(j.publishedAt),
    employmentType: j.employmentType ?? null,
    workModeHint: j.isRemote ? "remote" : (j.workplaceType?.toLowerCase().replace("onsite", "office") ?? null),
    salaryText: j.compensation?.scrapeableCompensationSalarySummary ?? j.compensation?.compensationTierSummary ?? null,
    raw: { ats: "ashby" },
  }));
}

/* ------------------------------ SmartRecruiters ------------------------------ */
type SrPosting = {
  id: string;
  name: string;
  releasedDate?: string;
  location?: { city?: string; region?: string; country?: string; remote?: boolean; hybrid?: boolean; fullLocation?: string };
  typeOfEmployment?: { label?: string };
  experienceLevel?: { label?: string };
  ref?: string;
};
type SrDetail = {
  jobAd?: { sections?: Record<string, { title?: string; text?: string }> };
};
async function smartrecruiters(c: BoardCompany, opts: BoardOptions): Promise<BoardResult> {
  const slug = encodeURIComponent(c.atsSlug!);
  // The postings list is paged (100 per page); read every page, up to a cap for very large employers.
  const maxPages = Number(process.env.SMARTRECRUITERS_MAX_PAGES ?? 10);
  const postings: SrPosting[] = [];
  let total = 0;
  for (let page = 0; page < maxPages; page++) {
    const data = await fetchJson<{ content: SrPosting[]; totalFound?: number }>(
      `https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=100&offset=${postings.length}`,
    );
    const got = data.content ?? [];
    total = data.totalFound ?? postings.length + got.length;
    postings.push(...got);
    if (!got.length || postings.length >= total) break;
  }
  const out: RawJob[] = [];
  // Full ads are downloaded one request per second, so each scan reads a limited number; the rest wait for the next.
  const budget = Number(process.env.SMARTRECRUITERS_MAX_DETAILS ?? 40);
  let downloaded = 0;
  let deferred = 0;
  for (const p of postings) {
    const job: RawJob = {
      externalId: `sr:${p.id}`,
      title: p.name,
      companyName: c.name,
      companyId: c.id,
      locationRaw: p.location?.fullLocation ?? ([p.location?.city, p.location?.region, p.location?.country].filter(Boolean).join(", ") || null),
      description: "",
      sourceUrl: `https://jobs.smartrecruiters.com/${slug}/${p.id}`,
      postedAt: parseDate(p.releasedDate),
      employmentType: p.typeOfEmployment?.label ?? null,
      workModeHint: p.location?.remote ? "remote" : p.location?.hybrid ? "hybrid" : null,
      raw: { ats: "smartrecruiters", level: p.experienceLevel?.label },
    };
    // Full ads only for new roles that could be kept and are relevant, to keep request volume low.
    if (wantsAd(c, job, opts)) {
      if (!canDownload(downloaded, budget, opts)) {
        deferred++;
        continue; // stored on a later scan, with its full ad
      }
      downloaded++;
      try {
        const d = await fetchJson<SrDetail>(`https://api.smartrecruiters.com/v1/companies/${slug}/postings/${p.id}`);
        job.description = Object.values(d.jobAd?.sections ?? {})
          .map((s) => `${s.title ?? ""}\n${htmlToText(s.text ?? "")}`)
          .join("\n\n");
      } catch {
        /* keep the listing without the full description */
      }
    }
    out.push(job);
  }
  // Deferred roles are new (never stored), so leaving them out cannot close a stored job.
  return { jobs: out, complete: postings.length >= total, deferred };
}

/* ------------------------------ Oracle Recruiting ------------------------------ */
// The public career site https://<host>/hcmUI/CandidateExperience/en/sites/<site> is served by Oracle's documented
// REST resources recruitingCEJobRequisitions and recruitingCEJobRequisitionDetails, which need no sign-in.

type OracleReq = {
  Id: string;
  Title: string;
  PostedDate?: string;
  PostingEndDate?: string | null;
  PrimaryLocation?: string;
  PrimaryLocationCountry?: string;
  WorkplaceTypeCode?: string | null;
  ShortDescriptionStr?: string | null;
  secondaryLocations?: { Name?: string }[];
};
type OracleDetail = {
  ExternalDescriptionStr?: string | null;
  ExternalResponsibilitiesStr?: string | null;
  ExternalQualificationsStr?: string | null;
  ExternalPostedStartDate?: string | null;
  ExternalPostedEndDate?: string | null;
  JobSchedule?: string | null;
};

export function oracleSite(careersUrl: string | null | undefined): { host: string; site: string } | null {
  if (!careersUrl) return null;
  try {
    const u = new URL(careersUrl);
    const m = u.pathname.match(/\/sites\/([^/?#]+)/);
    return m ? { host: u.host, site: decodeURIComponent(m[1]) } : null;
  } catch {
    return null;
  }
}

/** "Relationship Manager - HNI_Kotak Private Banking_0411_1780_1067555" -> "Relationship Manager - HNI – Kotak Private Banking". */
export function cleanOracleTitle(t: string): string {
  return t
    .replace(/(?:_(?:\d{3,}|HRR))+$/i, "")
    .replace(/\s*_\s*/g, " – ")
    .replace(/\s+/g, " ")
    .trim();
}

const ORACLE_MODE: Record<string, string> = { ORA_ON_SITE: "office", ORA_REMOTE: "remote", ORA_HYBRID: "hybrid" };

async function oracle(c: BoardCompany, opts: BoardOptions): Promise<BoardResult> {
  const where = oracleSite(c.careersUrl);
  if (!where) throw new Error("Set the Careers URL to the Oracle career site (…/hcmUI/CandidateExperience/en/sites/<site>).");
  const api = `https://${where.host}/hcmRestApi/resources/latest`;
  const site = encodeURIComponent(where.site);
  const list = (finder: string) =>
    fetchJson<{ items?: { TotalJobsCount?: number; requisitionList?: OracleReq[] }[] }>(
      `${api}/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=findReqs;siteNumber=${site},${finder}`,
      { headers: { Accept: "application/json" } },
    );

  // Large employers list thousands of roles, so read searches for your target titles plus the newest postings.
  const seen = new Map<string, OracleReq>();
  for (const kw of (opts.keywords ?? []).slice(0, Number(process.env.ORACLE_KEYWORDS_PER_SCAN ?? 4))) {
    const term = kw.replace(/[–—\-/,;"]/g, " ").replace(/\s+/g, " ").trim();
    if (!term) continue;
    try {
      const d = await list(`keyword=${encodeURIComponent(term)},limit=50,sortBy=POSTING_DATES_DESC`);
      for (const r of d.items?.[0]?.requisitionList ?? []) if (!seen.has(r.Id)) seen.set(r.Id, r);
    } catch {
      /* one failed search does not stop the newest-postings read below */
    }
  }
  const recentMax = Number(process.env.ORACLE_MAX_RECENT ?? 400);
  for (let offset = 0; offset < recentMax; offset += 200) {
    const d = await list(`limit=${Math.min(200, recentMax - offset)},offset=${offset},sortBy=POSTING_DATES_DESC`);
    const rows = d.items?.[0]?.requisitionList ?? [];
    for (const r of rows) if (!seen.has(r.Id)) seen.set(r.Id, r);
    if (rows.length < 200) break;
  }

  const jobUrl = (id: string) => `https://${where.host}/hcmUI/CandidateExperience/en/sites/${site}/job/${encodeURIComponent(id)}`;
  const locationOf = (r: OracleReq) => [r.PrimaryLocation, ...(r.secondaryLocations ?? []).map((l) => l.Name)].filter(Boolean).join(" | ") || null;
  // A posting as stored: from the listing, completed by its full ad (d) when that was read.
  const toJob = (r: OracleReq, d: OracleDetail | null): RawJob => {
    const resp = htmlToText(d?.ExternalResponsibilitiesStr ?? "");
    return {
      externalId: `oracle:${where.host}:${r.Id}`,
      title: cleanOracleTitle(r.Title),
      companyName: c.name,
      companyId: c.id,
      locationRaw: locationOf(r),
      description: [htmlToText(d?.ExternalDescriptionStr || r.ShortDescriptionStr || ""), resp, htmlToText(d?.ExternalQualificationsStr ?? "")]
        .filter(Boolean)
        .join("\n\n"),
      responsibilities: resp
        ? resp
            .split("\n")
            .map((l) => l.replace(/^[•\-–]\s*/, "").trim())
            .filter(Boolean)
        : [],
      sourceUrl: jobUrl(r.Id),
      applyUrl: jobUrl(r.Id),
      postedAt: parseDate(d?.ExternalPostedStartDate ?? r.PostedDate),
      deadlineAt: parseDate(d?.ExternalPostedEndDate ?? r.PostingEndDate ?? null),
      employmentType: d?.JobSchedule ?? null,
      workModeHint: ORACLE_MODE[r.WorkplaceTypeCode ?? ""] ?? null,
      raw: { ats: "oracle", id: r.Id, title: r.Title },
    };
  };
  // Full ads only for new roles that could be kept and are relevant: title matches first (they were read first), then
  // the newest postings. A scan downloads a limited number (one request per second); the other new relevant roles wait
  // for the next scan, so every stored role has its full ad.
  const budget = Number(process.env.ORACLE_MAX_DETAILS ?? 100);
  let downloaded = 0;
  let deferred = 0;

  const jobs: RawJob[] = [];
  for (const r of seen.values()) {
    let d: OracleDetail | null = null;
    if (wantsAd(c, toJob(r, null), opts)) {
      if (!canDownload(downloaded, budget, opts)) {
        deferred++;
        continue; // stored on a later scan, with its full ad
      }
      downloaded++;
      try {
        const res = await fetchJson<{ items?: OracleDetail[] }>(
          `${api}/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%22${encodeURIComponent(r.Id)}%22,siteNumber=${site}`,
          { headers: { Accept: "application/json" } },
        );
        d = res.items?.[0] ?? null;
      } catch {
        /* keep the listing without the full description */
      }
    }
    jobs.push(toJob(r, d));
  }
  return { jobs, complete: false, deferred };
}

/* ------------------------- Generic career page (JSON-LD) ------------------------- */
async function careerPage(c: BoardCompany): Promise<RawJob[]> {
  const url = c.careersUrl;
  if (!url) throw new Error("No careers URL set.");
  if (!(await robotsAllowed(url))) throw new Error("robots.txt disallows automated access to this careers page. Use manual import.");
  const res = await politeFetch(url, { headers: { Accept: "text/html" } });
  if (!res.ok) throw new Error(`HTTP ${res.status} from careers page`);
  const html = await res.text();
  const jobs: RawJob[] = [];
  for (const p of extractJobPostings(html)) {
    const j = rawJobFromJsonLd(p, url);
    if (j) jobs.push({ ...j, companyName: j.companyName || c.name, companyId: c.id });
  }
  if (jobs.length) return jobs;

  // Listing pages usually link to individual postings, which carry the JSON-LD. Follow a few same-site links.
  const origin = new URL(url).origin;
  const links = new Set<string>();
  for (const m of html.matchAll(/href=["']([^"'#]+)["']/gi)) {
    try {
      const u: URL = new URL(m[1], url);
      if (u.origin === origin && /\/(job|jobs|career|careers|opening|openings|position|vacanc|requisition)s?\/[^/?]{3,}/i.test(u.pathname) && u.toString() !== url) {
        links.add(u.toString());
      }
    } catch {
      /* ignore bad hrefs */
    }
    if (links.size >= Number(process.env.CAREERPAGE_MAX_LINKS ?? 15)) break;
  }
  for (const link of links) {
    if (!(await robotsAllowed(link))) continue;
    try {
      const r = await politeFetch(link, { headers: { Accept: "text/html" } });
      if (!r.ok) continue;
      for (const p of extractJobPostings(await r.text())) {
        const j = rawJobFromJsonLd(p, link);
        if (j) jobs.push({ ...j, companyName: j.companyName || c.name, companyId: c.id });
      }
    } catch {
      /* skip unreachable posting */
    }
  }
  if (!jobs.length) {
    throw new Error(
      "No machine-readable job postings found. The page may be rendered with JavaScript or use an unsupported ATS — use manual URL import for its openings.",
    );
  }
  return jobs;
}

async function readBoard(c: BoardCompany, opts: BoardOptions): Promise<BoardResult> {
  switch (c.atsType) {
    case "greenhouse":
      return { jobs: await greenhouse(c), complete: true };
    case "lever":
      return { jobs: await lever(c), complete: true };
    case "ashby":
      return { jobs: await ashby(c), complete: true };
    case "smartrecruiters":
      return smartrecruiters(c, opts);
    case "oracle":
      return oracle(c, opts);
    case "careerpage":
      return { jobs: await careerPage(c), complete: false };
    default:
      throw new Error("No careers source configured. Set an ATS type and board id, or a careers page URL.");
  }
}

/**
 * An international employer's board lists roles everywhere. India-based roles stay as they are; remote roles open
 * to India (worldwide, APAC, Asia) are marked as such; everything else is marked as not open to India, so a location
 * the parser does not recognise (e.g. "SF, NYC") is never mistaken for an Indian one.
 */
export function markIndiaEligibility(jobs: RawJob[]): RawJob[] {
  return jobs.map((j) => {
    if (parseLocation(j.locationRaw).country === "India") return j;
    const region = openRemoteRegion(j.locationRaw, j.workModeHint ?? detectWorkMode(j.locationRaw, j.title));
    return region ? { ...j, openToIndia: true, region, workModeHint: "remote" } : { ...j, openToIndia: false };
  });
}

export async function fetchCompanyBoard(c: BoardCompany, opts: BoardOptions = {}): Promise<BoardResult> {
  const res = await readBoard(c, opts);
  return c.isInternational ? { ...res, jobs: markIndiaEligibility(res.jobs) } : res;
}

export function companyBoardConfigured(c: Pick<Company, "atsType" | "atsSlug" | "careersUrl">) {
  if (c.atsType === "careerpage") return Boolean(c.careersUrl);
  if (c.atsType === "oracle") return Boolean(oracleSite(c.careersUrl));
  return Boolean(c.atsType && c.atsSlug);
}
