import "server-only";
import Papa from "papaparse";
import { aiConfigured } from "@/lib/ai/client";
import { ingestJobs, type IngestStats } from "@/lib/ingest";
import { analyzeJobs } from "@/lib/matching";
import { notifyForJobs } from "@/lib/notify";
import { htmlToText, parseDate, decodeEntities } from "@/lib/parse/normalize";
import { extractJobFromText } from "@/lib/resume";
import { politeFetch } from "@/lib/sources/http";
import { extractJobPostings, rawJobFromJsonLd } from "@/lib/sources/jsonld";
import { portalFromUrl } from "@/lib/sources/registry";
import type { RawJob } from "@/lib/sources/types";

export class NeedsPasteError extends Error {}

/** Try to read a single posting from its public page (schema.org JobPosting). Never bypasses blocks or logins. */
export async function readPostingFromUrl(url: string): Promise<RawJob> {
  let res: Response;
  try {
    res = await politeFetch(url, { headers: { Accept: "text/html" }, timeoutMs: 20000 });
  } catch (err) {
    throw new NeedsPasteError(`Couldn't reach the page (${(err as Error).message}). Paste the job description instead.`);
  }
  if (!res.ok) {
    throw new NeedsPasteError(
      `The site returned HTTP ${res.status}${res.status === 999 || res.status === 403 ? " (it blocks automated access)" : ""}. Paste the job description text and we'll keep the URL as the source link.`,
    );
  }
  const finalUrl = res.url || url;
  if (/\/(login|signin|authwall|checkpoint)/i.test(new URL(finalUrl).pathname)) {
    throw new NeedsPasteError("The page requires sign-in. Paste the job description text instead.");
  }
  const html = await res.text();
  const posting = extractJobPostings(html)[0];
  if (posting) {
    const job = rawJobFromJsonLd(posting, url);
    if (job) return { ...job, sourceUrl: url };
  }
  throw new NeedsPasteError(
    "This page doesn't expose machine-readable job data (it's probably rendered with JavaScript). Paste the job description text and it will be imported with this URL.",
  );
}

/** Build a job from pasted text: AI extraction when configured, otherwise simple heuristics + the fields you typed. */
export async function postingFromText(
  url: string,
  text: string,
  hints: { title?: string; company?: string; location?: string; salary?: string },
): Promise<RawJob> {
  const clean = htmlToText(text).slice(0, 40000);
  if (aiConfigured()) {
    const x = await extractJobFromText(clean);
    return {
      title: hints.title || x.title,
      companyName: hints.company || x.company,
      locationRaw: hints.location || x.location,
      description: clean,
      sourceUrl: url,
      salaryText: hints.salary || x.salary_text,
      experienceText: x.experience_text,
      employmentType: x.employment_type !== "unknown" ? x.employment_type : null,
      workModeHint: x.work_mode !== "unknown" ? x.work_mode : null,
      skills: x.skills,
      responsibilities: x.responsibilities,
      education: x.education,
      industry: x.industry,
      deadlineAt: parseDate(x.deadline),
      raw: { import: "paste", extractedBy: "ai" },
    };
  }
  const firstLine = clean.split("\n").find((l) => l.trim().length > 3) ?? "";
  if (!hints.title && !firstLine) throw new Error("Enter at least a job title.");
  if (!hints.company) throw new Error("Enter the company name (AI extraction is not configured).");
  return {
    title: hints.title || firstLine.slice(0, 120),
    companyName: hints.company,
    locationRaw: hints.location || null,
    description: clean,
    sourceUrl: url,
    salaryText: hints.salary || null,
    raw: { import: "paste", extractedBy: "heuristics" },
  };
}

export async function importJobs(raw: RawJob[], sourceKeyOverride?: string) {
  const groups = new Map<string, RawJob[]>();
  for (const r of raw) {
    const key = sourceKeyOverride ?? portalFromUrl(r.sourceUrl).key;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const totals: IngestStats = { fetched: 0, newIds: [], updated: 0, duplicates: 0, filtered: 0, rejected: 0, rejectReasons: {} };
  for (const [key, list] of groups) {
    const name = key === "manual" ? "Manual import" : portalFromUrl(list[0].sourceUrl).name;
    const s = await ingestJobs(list, key, name, { skipRelevanceFilter: true });
    totals.fetched += s.fetched;
    totals.newIds.push(...s.newIds);
    totals.updated += s.updated;
    totals.duplicates += s.duplicates;
    totals.filtered += s.filtered;
    totals.rejected += s.rejected;
    for (const [k, v] of Object.entries(s.rejectReasons)) totals.rejectReasons[k] = (totals.rejectReasons[k] ?? 0) + v;
  }
  if (totals.newIds.length) {
    await analyzeJobs(totals.newIds, { force: totals.newIds.length <= 5 });
    await notifyForJobs(totals.newIds);
  }
  return totals;
}

/** CSV columns (case-insensitive): title, company, url (required); location, salary, description, posted_at, experience, work_mode, employment_type. */
export function parseJobsCsv(csv: string): { jobs: RawJob[]; errors: string[] } {
  const parsed = Papa.parse<Record<string, string>>(csv, { header: true, skipEmptyLines: true, transformHeader: (h) => h.trim().toLowerCase().replace(/\s+/g, "_") });
  const errors: string[] = parsed.errors.slice(0, 5).map((e) => `Row ${e.row}: ${e.message}`);
  const jobs: RawJob[] = [];
  parsed.data.forEach((r, i) => {
    const url = r.url || r.source_url || r.link || r.job_url;
    const title = r.title || r.job_title || r.position;
    const company = r.company || r.company_name || r.employer;
    if (!url || !title || !company) {
      errors.push(`Row ${i + 2}: needs title, company and url`);
      return;
    }
    jobs.push({
      title: decodeEntities(title),
      companyName: company,
      sourceUrl: url,
      locationRaw: r.location || null,
      salaryText: r.salary || null,
      description: r.description || "",
      postedAt: parseDate(r.posted_at || r.date_posted || r.posted),
      experienceText: r.experience || null,
      workModeHint: r.work_mode ? r.work_mode.toLowerCase() : null,
      employmentType: r.employment_type || null,
      raw: { import: "csv" },
    });
  });
  return { jobs, errors };
}
