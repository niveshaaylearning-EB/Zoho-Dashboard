import "server-only";
import { XMLParser } from "fast-xml-parser";
import { foreignSalaryToLpa } from "@/lib/fx";
import { locationStatementRegion, regionFromPlaces, titleExcludesIndia } from "@/lib/parse/job-fields";
import { htmlToText, parseDate } from "@/lib/parse/normalize";
import { cleanQuery, rotateQueries, xmlLink, xmlText } from "./aggregators";
import { fetchJson, HttpError, politeFetch } from "./http";
import type { ConnectorContext, ConnectorResult, RawJob } from "./types";

/**
 * International remote-job boards. Each keeps only roles that someone living in India may take: open worldwide,
 * to India, or to a region that includes India (APAC, Asia). Every job keeps the board's own link, and apply links
 * are passed through unchanged, as each board's terms ask.
 */

const remoteLocation = (region: string) => `Remote (${region})`;

async function salaryFields(s: { currency?: string | null; min?: number | null; max?: number | null; period?: string | null }) {
  const conv = await foreignSalaryToLpa(s);
  return conv ? { salaryText: conv.text, salaryMinLpa: conv.minLpa, salaryMaxLpa: conv.maxLpa } : {};
}

/* -------------------------------- Himalayas -------------------------------- */
// https://himalayas.app/api — country=IN returns jobs open to applicants in India, worldwide roles included.

type HimalayasJob = {
  title: string;
  excerpt?: string;
  companyName: string;
  companySlug?: string;
  companyLogo?: string;
  employmentType?: string;
  minSalary?: number | null;
  maxSalary?: number | null;
  currency?: string | null;
  salaryPeriod?: string | null;
  seniority?: string[];
  locationRestrictions?: string[];
  timezoneRestrictions?: number[];
  categories?: string[];
  description?: string;
  pubDate?: number;
  expiryDate?: number;
  applicationLink: string;
  guid: string;
};

export async function runHimalayas(ctx: ConnectorContext): Promise<ConnectorResult> {
  const base = process.env.HIMALAYAS_API_BASE || "https://himalayas.app";
  const key = process.env.HIMALAYAS_API_KEY;
  const perRun = Number(ctx.config.queriesPerScan ?? 8);
  const { slice, next } = rotateQueries(ctx, perRun);
  const jobs: RawJob[] = [];
  const warnings: string[] = [];
  let dropped = 0;
  for (const q of slice) {
    // No page parameter: one page of the most recent matches per title (the site's robots.txt disallows paged URLs).
    const url = `${base}/jobs/api/search?q=${encodeURIComponent(cleanQuery(q.title))}&country=IN&sort=recent`;
    try {
      const data = await fetchJson<{ jobs?: HimalayasJob[] }>(url, {
        headers: { Accept: "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      });
      for (const j of data.jobs ?? []) {
        const places = j.locationRestrictions ?? [];
        const region = regionFromPlaces(places, true);
        if (!j.title || !j.guid || !j.applicationLink || !region || titleExcludesIndia(j.title)) {
          dropped++;
          continue;
        }
        jobs.push({
          externalId: `himalayas:${j.guid}`.slice(0, 200),
          title: j.title,
          companyName: j.companyName,
          companyLogoUrl: j.companyLogo || null,
          locationRaw: remoteLocation(places.length > 3 ? region : places.join(", ") || region),
          description: htmlToText(j.description || j.excerpt || ""),
          sourceUrl: j.guid,
          applyUrl: j.applicationLink,
          postedAt: parseDate(j.pubDate),
          deadlineAt: parseDate(j.expiryDate),
          employmentType: j.employmentType ?? null,
          workModeHint: "remote",
          openToIndia: true,
          region,
          ...(await salaryFields({ currency: j.currency, min: j.minSalary, max: j.maxSalary, period: j.salaryPeriod })),
          raw: { board: "himalayas", seniority: j.seniority, categories: j.categories, timezones: j.timezoneRestrictions },
        });
      }
    } catch (err) {
      if (err instanceof HttpError && (err.status === 401 || err.status === 403)) throw err;
      warnings.push(`"${q.title}": ${(err as Error).message}`);
      if (err instanceof HttpError && err.status === 429) break; // rate-limited: stop for this scan
    }
  }
  if (slice.length && warnings.length === slice.length) throw new Error(warnings[0]);
  if (dropped) ctx.log(`Himalayas: skipped ${dropped} result(s) not open to applicants in India.`);
  return { jobs, warnings, nextConfig: { cursor: next } };
}

/* ----------------------------- We Work Remotely ----------------------------- */
// Public category RSS feeds: https://weworkremotely.com/remote-job-rss-feed

export const WWR_DEFAULT_FEEDS = [
  "https://weworkremotely.com/categories/remote-customer-support-jobs.rss",
  "https://weworkremotely.com/categories/remote-sales-and-marketing-jobs.rss",
  "https://weworkremotely.com/categories/remote-management-and-finance-jobs.rss",
  "https://weworkremotely.com/categories/remote-product-jobs.rss",
  "https://weworkremotely.com/categories/all-other-remote-jobs.rss",
];

const stripFlags = (s: string) => s.replace(/[\u{1F1E6}-\u{1F1FF}]/gu, "").trim();

/** WWR items carry a region ("Anywhere in the World", "USA Only", "Asia Only") and, for some, a country list. */
export function wwrRegion(region: string, country: string): string | null {
  const countries = stripFlags(country)
    .split(/\s*,\s*|\s+and\s+/)
    .map((c) => c.trim())
    .filter(Boolean);
  if (countries.length) return regionFromPlaces(countries);
  return regionFromPlaces([region]);
}

/**
 * The region a WWR listing is open to, or null when it is not open to applicants in India. WWR files many listings it
 * imports from employers' job boards under "Anywhere in the World", while the ad's own first line says where the job
 * really is ("Headquarters: Remote - USA", "US - Remote", "Remote within Canada or United States"). That line wins
 * when it names places; WWR's region is used when it says nothing about place ("Remote", or no such line). A line
 * naming only a city abroad also excludes the listing, even though for a few employers it is just their head office.
 */
export function wwrListingRegion(region: string, country: string, descriptionText: string): string | null {
  const feedRegion = wwrRegion(region, country);
  if (!feedRegion) return null;
  const line = descriptionText.match(/^\s*Headquarters:[ \t]*([^\n]*)/i)?.[1] ?? "";
  const stated = locationStatementRegion(line);
  if (stated === null) return null;
  return stated && stated !== "Worldwide" ? stated : feedRegion;
}

export async function runWeWorkRemotely(ctx: ConnectorContext): Promise<ConnectorResult> {
  const configured = ((ctx.config.feeds as string[] | undefined) ?? []).filter(Boolean);
  const feeds = configured.length ? configured : WWR_DEFAULT_FEEDS;
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", parseTagValue: false });
  const jobs: RawJob[] = [];
  const warnings: string[] = [];
  let dropped = 0;
  for (const feed of feeds) {
    try {
      const res = await politeFetch(feed, { headers: { Accept: "application/rss+xml, application/xml, text/xml" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const doc = parser.parse(await res.text());
      const items: Record<string, unknown>[] = [].concat(doc?.rss?.channel?.item ?? []);
      for (const it of items) {
        const full = xmlText(it.title).trim();
        const link = xmlLink(it.link) || xmlText(it.guid);
        const colon = full.indexOf(": ");
        const company = colon > 0 ? full.slice(0, colon).trim() : "";
        const title = colon > 0 ? full.slice(colon + 2).trim() : full;
        const description = htmlToText(xmlText(it.description));
        const region = wwrListingRegion(xmlText(it.region), xmlText(it.country), description);
        if (!title || !/^https?:\/\//i.test(link) || !region || titleExcludesIndia(title)) {
          dropped++;
          continue;
        }
        jobs.push({
          externalId: `wwr:${xmlText(it.guid) || link}`.slice(0, 200),
          title,
          companyName: company || "Unknown company",
          locationRaw: remoteLocation(region),
          description,
          sourceUrl: link,
          applyUrl: link,
          postedAt: parseDate(xmlText(it.pubDate) || null),
          deadlineAt: parseDate(xmlText(it.expires_at) || null),
          employmentType: xmlText(it.type) || null,
          workModeHint: "remote",
          openToIndia: true,
          region,
          raw: { board: "weworkremotely", category: xmlText(it.category), region: xmlText(it.region) },
        });
      }
    } catch (err) {
      warnings.push(`${feed}: ${(err as Error).message}`);
    }
  }
  if (feeds.length && warnings.length === feeds.length) throw new Error(warnings[0]);
  if (dropped) ctx.log(`We Work Remotely: skipped ${dropped} listing(s) not open to applicants in India.`);
  return { jobs, warnings };
}

/* ---------------------------------- Jobicy ---------------------------------- */
// https://jobicy.com/jobs-rss-feed — credit Jobicy and send applicants to the job's Jobicy URL.

type JobicyJob = {
  id: number;
  url: string;
  jobTitle: string;
  companyName: string;
  companyLogo?: string;
  jobIndustry?: string[];
  jobType?: string[];
  jobGeo?: string;
  jobLevel?: string;
  jobExcerpt?: string;
  jobDescription?: string;
  pubDate?: string;
  expiryDate?: string;
  salaryMin?: number;
  salaryMax?: number;
  salaryCurrency?: string;
  salaryPeriod?: string;
};

export const JOBICY_DEFAULTS = {
  geo: "anywhere,apac",
  industry: "supporting,management,business,seller,accounting-finance,legal",
  count: 100,
};

export async function runJobicy(ctx: ConnectorContext): Promise<ConnectorResult> {
  const base = process.env.JOBICY_API_BASE || "https://jobicy.com";
  const geo = String(ctx.config.geo ?? JOBICY_DEFAULTS.geo);
  const industry = String(ctx.config.industry ?? JOBICY_DEFAULTS.industry);
  const count = Math.max(1, Math.min(100, Number(ctx.config.count ?? JOBICY_DEFAULTS.count)));
  const url = `${base}/api/jobs?count=${count}&geo=${encodeURIComponent(geo)}&industry=${encodeURIComponent(industry)}`;
  const data = await fetchJson<{ jobs?: JobicyJob[] }>(url, { headers: { Accept: "application/json" } });
  const jobs: RawJob[] = [];
  let dropped = 0;
  for (const j of data.jobs ?? []) {
    const places = (j.jobGeo ?? "").split(",").map((s) => s.trim());
    const region = regionFromPlaces(places);
    if (!j.jobTitle || !j.url || !region || titleExcludesIndia(j.jobTitle)) {
      dropped++;
      continue;
    }
    jobs.push({
      externalId: `jobicy:${j.id}`,
      title: htmlToText(j.jobTitle),
      companyName: htmlToText(j.companyName),
      companyLogoUrl: j.companyLogo || null,
      locationRaw: remoteLocation(places.filter(Boolean).join(", ") || region),
      description: htmlToText(j.jobDescription ?? j.jobExcerpt ?? ""),
      sourceUrl: j.url,
      applyUrl: j.url,
      postedAt: parseDate(j.pubDate),
      deadlineAt: parseDate(j.expiryDate),
      employmentType: j.jobType?.[0] ?? null,
      workModeHint: "remote",
      openToIndia: true,
      region,
      ...(await salaryFields({ currency: j.salaryCurrency, min: j.salaryMin, max: j.salaryMax, period: j.salaryPeriod })),
      raw: { board: "jobicy", industry: j.jobIndustry, level: j.jobLevel, geo: j.jobGeo },
    });
  }
  if (dropped) ctx.log(`Jobicy: skipped ${dropped} listing(s) not open to applicants in India.`);
  return { jobs };
}
