import crypto from "node:crypto";

const TRACKING_PARAMS = /^(utm_[a-z]+|fbclid|gclid|gclsrc|dclid|msclkid|mc_cid|mc_eid|ref|ref_src|source|igshid|yclid|_hsenc|_hsmi|si)$/i;

/** Canonical form of a URL for matching: https, lowercase host without www, no tracking params,
 * no fragment, no trailing slash. Returns null for anything that isn't an http(s) URL. */
export function canonicalizeUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.protocol = "https:";
    u.hostname = u.hostname.toLowerCase().replace(/^www\./, "");
    u.hash = "";
    for (const key of [...u.searchParams.keys()]) if (TRACKING_PARAMS.test(key)) u.searchParams.delete(key);
    u.searchParams.sort();
    let s = u.toString();
    if (s.endsWith("/") && u.pathname !== "/") s = s.slice(0, -1);
    return s;
  } catch {
    return null;
  }
}

export function domainOf(url: string | null | undefined): string | null {
  try {
    return url ? new URL(url).hostname.toLowerCase().replace(/^www\./, "") : null;
  } catch {
    return null;
  }
}

const STOPWORDS = new Set(["the", "of", "and", "for", "in", "a", "an", "india", "indian", "edition", "annual", "event"]);

/** Lowercase, punctuation-free, single-spaced — the year is kept (editions are separate events). */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[’'`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** The name without years or edition numbers, for linking editions of the same series. */
export function seriesKey(name: string): string {
  return normalizeName(name)
    .replace(/\b(19|20)\d{2}\b/g, " ")
    .replace(/\b\d+(st|nd|rd|th)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(s: string): Set<string> {
  return new Set(seriesKey(s).split(" ").filter((t) => t && !STOPWORDS.has(t)));
}

/** Word-overlap similarity of two event names, 0..1 (years ignored). */
export function nameSimilarity(a: string, b: string): number {
  const A = tokens(a);
  const B = tokens(b);
  if (!A.size || !B.size) return 0;
  let shared = 0;
  for (const t of A) if (B.has(t)) shared++;
  return shared / (A.size + B.size - shared);
}

export function sha256(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

/** Today's date in India as YYYY-MM-DD. */
export function todayIst(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Valid YYYY-MM-DD or null. */
export function isoDateOrNull(v: unknown): string | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? null : v;
}

/** Do two date ranges overlap (or come within `slackDays`)? Unknown dates never "match". */
export function datesOverlap(aStart: string | null, aEnd: string | null, bStart: string | null, bEnd: string | null, slackDays = 3): boolean {
  if (!aStart || !bStart) return false;
  const aE = addDays(aEnd ?? aStart, slackDays);
  const bE = addDays(bEnd ?? bStart, slackDays);
  return addDays(aStart, -slackDays) <= bE && addDays(bStart, -slackDays) <= aE;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
