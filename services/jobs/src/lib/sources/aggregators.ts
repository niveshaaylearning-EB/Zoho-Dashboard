import "server-only";
import { XMLParser } from "fast-xml-parser";
import { htmlToText, parseDate, parseRelativeDate } from "@/lib/parse/normalize";
import { lpaFromAnnualRupees } from "@/lib/parse/salary";
import { fetchJson, politeFetch, HttpError } from "./http";
import type { ConnectorContext, ConnectorResult, RawJob, SearchQuery } from "./types";

/** Pick this run's slice of queries, rotating through the full list across runs. */
export function rotateQueries(ctx: ConnectorContext, perRun: number) {
  const all = ctx.queries;
  if (!all.length) return { slice: [] as SearchQuery[], next: 0 };
  const cursor = Number(ctx.config.cursor ?? 0) % all.length;
  const slice: SearchQuery[] = [];
  for (let i = 0; i < Math.min(perRun, all.length); i++) slice.push(all[(cursor + i) % all.length]);
  return { slice, next: (cursor + slice.length) % all.length };
}

export const cleanQuery = (t: string) => t.replace(/[–—\-/]/g, " ").replace(/\s+/g, " ").trim();

/* --------------------------------- Adzuna --------------------------------- */

type AdzunaResult = {
  id: string;
  title: string;
  description: string;
  created: string;
  redirect_url: string;
  company?: { display_name?: string };
  location?: { display_name?: string; area?: string[] };
  salary_min?: number;
  salary_max?: number;
  salary_is_predicted?: string | number;
  contract_time?: string;
  contract_type?: string;
  category?: { label?: string };
};

export async function runAdzuna(ctx: ConnectorContext): Promise<ConnectorResult> {
  const appId = process.env.ADZUNA_APP_ID;
  const appKey = process.env.ADZUNA_APP_KEY;
  if (!appId || !appKey) throw new Error("ADZUNA_APP_ID / ADZUNA_APP_KEY are not set.");
  const perRun = Number(ctx.config.queriesPerScan ?? 12);
  const perQuery = Math.min(50, Number(ctx.config.resultsPerQuery ?? 50));
  const maxDays = Number(ctx.config.maxDaysOld ?? 30);
  const { slice, next } = rotateQueries(ctx, perRun);
  const jobs: RawJob[] = [];
  const warnings: string[] = [];
  for (const q of slice) {
    const params = new URLSearchParams({
      app_id: appId,
      app_key: appKey,
      results_per_page: String(perQuery),
      what: cleanQuery(q.title),
      max_days_old: String(maxDays),
      sort_by: "date",
      "content-type": "application/json",
    });
    try {
      const data = await fetchJson<{ results: AdzunaResult[] }>(`https://api.adzuna.com/v1/api/jobs/in/search/1?${params}`);
      for (const r of data.results ?? []) {
        const predicted = String(r.salary_is_predicted ?? "0") === "1";
        const sal = lpaFromAnnualRupees(r.salary_min, r.salary_max);
        jobs.push({
          externalId: `adzuna:${r.id}`,
          title: r.title.replace(/<\/?strong>/g, ""),
          companyName: r.company?.display_name ?? "Unknown company",
          locationRaw: r.location?.display_name ?? null,
          description: htmlToText(r.description),
          sourceUrl: r.redirect_url,
          postedAt: parseDate(r.created),
          salaryMinLpa: sal.minLpa,
          salaryMaxLpa: sal.maxLpa,
          salaryIsEstimated: predicted,
          employmentType: [r.contract_time, r.contract_type].filter(Boolean).join(" ") || null,
          industry: r.category?.label ?? null,
          raw: { adzuna: { id: r.id, category: r.category?.label, query: q.title, descriptionIsSnippet: true } },
        });
      }
      ctx.log(`Adzuna "${q.title}": ${data.results?.length ?? 0} results`);
    } catch (err) {
      warnings.push(`Adzuna "${q.title}": ${(err as Error).message}`);
      if (err instanceof HttpError && (err.status === 401 || err.status === 403)) throw err;
    }
  }
  if (slice.length && warnings.length === slice.length) throw new Error(warnings[0]);
  return { jobs, warnings, nextConfig: { cursor: next } };
}

/* --------------------------------- Jooble --------------------------------- */

type JoobleJob = {
  id: string | number;
  title: string;
  location?: string;
  snippet?: string;
  salary?: string;
  source?: string;
  type?: string;
  link: string;
  company?: string;
  updated?: string;
};

export async function runJooble(ctx: ConnectorContext): Promise<ConnectorResult> {
  const key = process.env.JOOBLE_API_KEY;
  if (!key) throw new Error("JOOBLE_API_KEY is not set.");
  const host = process.env.JOOBLE_API_HOST || "https://jooble.org";
  const perRun = Number(ctx.config.queriesPerScan ?? 10);
  const location = String(ctx.config.location ?? "India");
  const { slice, next } = rotateQueries(ctx, perRun);
  const jobs: RawJob[] = [];
  const warnings: string[] = [];
  for (const q of slice) {
    try {
      const data = await fetchJson<{ jobs?: JoobleJob[] }>(`${host}/api/${encodeURIComponent(key)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keywords: cleanQuery(q.title), location, page: "1" }),
      });
      for (const j of data.jobs ?? []) {
        jobs.push({
          externalId: `jooble:${j.id}`,
          title: htmlToText(j.title),
          companyName: j.company || "Unknown company",
          locationRaw: j.location ?? null,
          description: htmlToText(j.snippet ?? ""),
          sourceUrl: j.link,
          postedAt: parseDate(j.updated),
          salaryText: j.salary || null,
          employmentType: j.type || null,
          raw: { jooble: { id: j.id, via: j.source, query: q.title, descriptionIsSnippet: true } },
        });
      }
      ctx.log(`Jooble "${q.title}": ${data.jobs?.length ?? 0} results`);
    } catch (err) {
      warnings.push(`Jooble "${q.title}": ${(err as Error).message}`);
      if (err instanceof HttpError && (err.status === 401 || err.status === 403)) throw err;
    }
  }
  if (slice.length && warnings.length === slice.length) throw new Error(warnings[0]);
  return { jobs, warnings, nextConfig: { cursor: next } };
}

/* ------------------------- Google Jobs via SerpApi ------------------------- */

type SerpJob = {
  title: string;
  company_name: string;
  location?: string;
  via?: string;
  description?: string;
  thumbnail?: string;
  job_id?: string;
  share_link?: string;
  apply_options?: { title?: string; link: string }[];
  job_highlights?: { title?: string; items?: string[] }[];
  detected_extensions?: { posted_at?: string; schedule_type?: string; salary?: string; work_from_home?: boolean };
  extensions?: string[];
};

export async function runSerpApi(ctx: ConnectorContext): Promise<ConnectorResult> {
  const key = process.env.SERPAPI_API_KEY;
  if (!key) throw new Error("SERPAPI_API_KEY is not set.");
  const perRun = Number(ctx.config.queriesPerScan ?? 8);
  const location = String(ctx.config.location ?? "India");
  const { slice, next } = rotateQueries(ctx, perRun);
  const jobs: RawJob[] = [];
  const warnings: string[] = [];
  for (const q of slice) {
    const params = new URLSearchParams({
      engine: "google_jobs",
      q: cleanQuery(q.title),
      location,
      google_domain: "google.co.in",
      gl: "in",
      hl: "en",
      api_key: key,
    });
    try {
      const data = await fetchJson<{ jobs_results?: SerpJob[]; error?: string }>(`https://serpapi.com/search.json?${params}`, { timeoutMs: 45000 });
      if (data.error && !/hasn't returned any results/i.test(data.error)) throw new Error(data.error);
      for (const j of data.jobs_results ?? []) {
        const apply = j.apply_options?.[0]?.link;
        const url = apply ?? j.share_link;
        if (!url) continue; // never store a job without a real link
        const responsibilities = j.job_highlights?.find((h) => /responsib/i.test(h.title ?? ""))?.items ?? [];
        const quals = j.job_highlights?.find((h) => /qualif/i.test(h.title ?? ""))?.items ?? [];
        jobs.push({
          externalId: j.job_id ? `gjobs:${j.job_id.slice(0, 120)}` : null,
          title: j.title,
          companyName: j.company_name,
          companyLogoUrl: j.thumbnail ?? null,
          locationRaw: j.location ?? null,
          description: [j.description ?? "", quals.length ? `\nQualifications:\n• ${quals.join("\n• ")}` : ""].join(""),
          responsibilities,
          sourceUrl: url,
          applyUrl: apply ?? null,
          postedAt: parseRelativeDate(j.detected_extensions?.posted_at),
          salaryText: j.detected_extensions?.salary ?? null,
          employmentType: j.detected_extensions?.schedule_type ?? null,
          workModeHint: j.detected_extensions?.work_from_home ? "remote" : null,
          raw: { gjobs: { via: j.via, query: q.title, applyOptions: j.apply_options?.map((a) => a.title) } },
        });
      }
      ctx.log(`Google Jobs "${q.title}": ${data.jobs_results?.length ?? 0} results`);
    } catch (err) {
      warnings.push(`Google Jobs "${q.title}": ${(err as Error).message}`);
      if (err instanceof HttpError && (err.status === 401 || err.status === 403)) throw err;
    }
  }
  if (slice.length && warnings.length === slice.length) throw new Error(warnings[0]);
  return { jobs, warnings, nextConfig: { cursor: next } };
}

/* ----------------------------------- RSS ---------------------------------- */

/** Text of a parsed XML node: elements with attributes (e.g. <guid isPermaLink="false">, <content type="html">) parse to objects. */
export function xmlText(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "object" && !Array.isArray(v)) return String((v as Record<string, unknown>)["#text"] ?? "");
  if (Array.isArray(v)) return xmlText(v[0]);
  return String(v);
}

/** RSS <link>text</link>, or the Atom <link href> with rel="alternate" (or no rel), else the first href. */
export function xmlLink(v: unknown): string {
  if (typeof v === "string") return v.trim();
  const links = (Array.isArray(v) ? v : [v]).filter((l): l is Record<string, string> => !!l && typeof l === "object");
  const best = links.find((l) => !l["@_rel"] || l["@_rel"] === "alternate") ?? links[0];
  return String(best?.["@_href"] ?? best?.["#text"] ?? "").trim();
}

export async function runRss(ctx: ConnectorContext): Promise<ConnectorResult> {
  const feeds = (ctx.config.feeds as string[] | undefined)?.filter(Boolean) ?? [];
  if (!feeds.length) return { jobs: [], warnings: ["No RSS feeds configured."] };
  // parseTagValue:false keeps long numeric GUIDs as exact strings (numbers would lose precision and collide).
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", parseTagValue: false });
  const jobs: RawJob[] = [];
  const warnings: string[] = [];
  for (const feed of feeds) {
    try {
      const res = await politeFetch(feed, { headers: { Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const doc = parser.parse(await res.text());
      const items: Record<string, unknown>[] = [].concat(doc?.rss?.channel?.item ?? doc?.feed?.entry ?? []);
      for (const it of items) {
        const title = xmlText(it.title).trim();
        const link = xmlLink(it.link);
        if (!title || !/^https?:\/\//i.test(link)) continue; // every job needs its real source link
        const desc = htmlToText(xmlText(it.description) || xmlText(it.summary) || xmlText(it.content));
        // Common title shapes: "Role at Company", "Role - Company", "Role | Company" (an author/creator field wins over the dash form).
        let role = title;
        const author = it.author as unknown;
        let company = xmlText(it["dc:creator"]) || (author && typeof author === "object" && !Array.isArray(author) ? xmlText((author as Record<string, unknown>).name) : "");
        const at = title.match(/^(.*?)\s+at\s+(.+)$/i);
        const dash = title.match(/^(.+?)\s+[|–-]\s+(.+)$/);
        if (at) [role, company] = [at[1], at[2]];
        else if (dash && !company) [role, company] = [dash[1], dash[2]];
        jobs.push({
          externalId: (xmlText(it.guid) || xmlText(it.id) || link).slice(0, 200),
          title: role.trim(),
          companyName: company.trim() || "Unknown company",
          description: desc,
          sourceUrl: link,
          postedAt: parseDate(xmlText(it.pubDate) || xmlText(it.published) || xmlText(it.updated) || null),
          raw: { rss: feed },
        });
      }
      ctx.log(`RSS ${new URL(feed).host}: ${items.length} items`);
    } catch (err) {
      warnings.push(`RSS ${feed}: ${(err as Error).message}`);
    }
  }
  if (warnings.length === feeds.length) throw new Error(warnings[0]);
  return { jobs, warnings };
}
