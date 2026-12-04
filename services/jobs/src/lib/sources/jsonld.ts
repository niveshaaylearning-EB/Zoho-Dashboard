import { htmlToText, parseDate, decodeEntities } from "@/lib/parse/normalize";
import type { RawJob } from "./types";

type Obj = Record<string, unknown>;

const asObj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : v == null ? [] : [v]);
const str = (v: unknown): string | null => (typeof v === "string" ? v.trim() || null : typeof v === "number" ? String(v) : null);

/** Find every schema.org JobPosting object in an HTML page's JSON-LD blocks. */
export function extractJobPostings(html: string): Obj[] {
  const out: Obj[] = [];
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const m of html.matchAll(re)) {
    let data: unknown;
    try {
      data = JSON.parse(m[1].trim());
    } catch {
      try {
        data = JSON.parse(decodeEntities(m[1].trim()).replace(/[\u0000-\u001f]+/g, " "));
      } catch {
        continue;
      }
    }
    const stack = asArr(data);
    while (stack.length) {
      const item = asObj(stack.pop());
      if (!item) continue;
      const type = asArr(item["@type"]).map(String);
      if (type.includes("JobPosting")) out.push(item);
      if (item["@graph"]) stack.push(...asArr(item["@graph"]));
      if (item.itemListElement) {
        for (const el of asArr(item.itemListElement)) {
          const o = asObj(el);
          if (o?.item) stack.push(o.item);
          else if (o) stack.push(o);
        }
      }
    }
  }
  return out;
}

function salaryFromJsonLd(bs: unknown): { text: string | null } {
  const o = asObj(bs);
  if (!o) return { text: null };
  const currency = str(o.currency) ?? "INR";
  const v = asObj(o.value);
  const min = v ? (v.minValue ?? v.value) : o.value;
  const max = v ? (v.maxValue ?? v.value) : o.value;
  const unit = (v ? str(v.unitText) : null) ?? "YEAR";
  if (min == null && max == null) return { text: null };
  const sym = currency.toUpperCase() === "INR" ? "₹" : `${currency} `;
  const per = unit.toUpperCase() === "MONTH" ? " a month" : unit.toUpperCase() === "HOUR" ? " an hour" : " a year";
  return { text: `${sym}${min ?? ""}${max != null && max !== min ? ` - ${sym}${max}` : ""}${per}` };
}

export function rawJobFromJsonLd(p: Obj, pageUrl: string): RawJob | null {
  const title = str(p.title) ?? str(p.name);
  if (!title) return null;
  const org = asObj(p.hiringOrganization);
  const companyName = (org && str(org.name)) ?? str(p.hiringOrganization) ?? "";
  const logo = org ? (str(org.logo) ?? str(asObj(org.logo)?.url)) : null;
  const locations = asArr(p.jobLocation)
    .map((l) => {
      const addr = asObj(asObj(l)?.address);
      if (!addr) return str(asObj(l)?.name) ?? str(l);
      return [str(addr.addressLocality), str(addr.addressRegion), str(asObj(addr.addressCountry)?.name) ?? str(addr.addressCountry)]
        .filter(Boolean)
        .join(", ");
    })
    .filter(Boolean)
    .join(" | ");
  const remote = asArr(p.jobLocationType).map(String).some((t) => /telecommute/i.test(t));
  const expReq = asObj(p.experienceRequirements);
  const months = expReq ? Number(expReq.monthsOfExperience) : NaN;
  const experienceText = isFinite(months) && months > 0 ? `${Math.round(months / 12)}+ years experience` : str(p.experienceRequirements);
  const edu = asObj(p.educationRequirements);
  const sal = salaryFromJsonLd(p.baseSalary ?? p.estimatedSalary);
  const url = str(p.url) ?? pageUrl;
  const ident = asObj(p.identifier);
  return {
    externalId: (ident && str(ident.value)) ?? str(p.identifier),
    title: decodeEntities(title),
    companyName: decodeEntities(companyName),
    companyLogoUrl: logo,
    locationRaw: remote ? `Remote${locations ? ` | ${locations}` : ""}` : locations || null,
    description: htmlToText(str(p.description) ?? ""),
    sourceUrl: url.startsWith("http") ? url : new URL(url, pageUrl).toString(),
    postedAt: parseDate(p.datePosted),
    deadlineAt: parseDate(p.validThrough),
    salaryText: sal.text,
    salaryIsEstimated: Boolean(p.estimatedSalary && !p.baseSalary),
    employmentType: asArr(p.employmentType).map(String).join(", ") || null,
    workModeHint: remote ? "remote" : null,
    experienceText,
    education: (edu && str(edu.credentialCategory)) ?? str(p.educationRequirements),
    skills: asArr(p.skills)
      .map(String)
      .flatMap((s) => s.split(/,|;/))
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 20),
    industry: str(p.industry),
    raw: { jsonld: true },
  };
}
