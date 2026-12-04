import { createHash } from "node:crypto";

const COMPANY_SUFFIXES =
  /\b(private|pvt|limited|ltd|llp|inc|incorporated|corp|corporation|co|company|india|plc|gmbh|services|svcs)\b\.?/g;

export function normalizeCompany(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[().,'’"]/g, " ")
    .replace(COMPANY_SUFFIXES, " ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const TITLE_SYNONYMS: [RegExp, string][] = [
  [/\bsr\.?\b/g, "senior"],
  [/\bjr\.?\b/g, "junior"],
  [/\bmgr\b/g, "manager"],
  [/\basst\.?\b/g, "assistant"],
  [/\bdy\.?\b/g, "deputy"],
  [/\bops\b/g, "operations"],
  [/\btl\b/g, "team leader"],
  [/\bteam lead\b/g, "team leader"],
  [/\bexec\b/g, "executive"],
  [/\brm\b/g, "relationship manager"],
];

export function normalizeTitle(title: string): string {
  let t = title.toLowerCase();
  // Drop bracketed noise like "(Remote)", "[Urgent]", job codes.
  t = t.replace(/\(.*?\)|\[.*?\]/g, " ");
  for (const [re, rep] of TITLE_SYNONYMS) t = t.replace(re, rep);
  return t
    .replace(/[–—\-|/,:]+/g, " ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Stable identity of a posting across portals: same company + same normalized title + same city/mode. */
export function jobFingerprint(company: string, title: string, cityOrMode: string | null | undefined): string {
  const key = [normalizeCompany(company), normalizeTitle(title), (cityOrMode ?? "").toLowerCase().trim()].join("|");
  return createHash("sha1").update(key).digest("hex");
}

export function htmlToText(html: string | null | undefined): string {
  if (!html) return "";
  let s = html;
  // Some APIs return HTML-escaped HTML (Greenhouse). Unescape once first.
  if (/&lt;\w/.test(s)) s = decodeEntities(s);
  s = s
    .replace(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, " ")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\s*li[^>]*>/gi, "\n• ")
    .replace(/<\s*\/\s*(p|div|h[1-6]|ul|ol|li|tr|section)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  s = decodeEntities(s);
  return s
    .split("\n")
    .map((l) => l.replace(/[ \t ]+/g, " ").trim())
    .filter((l, i, arr) => l || (i > 0 && arr[i - 1]))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&rsquo;|&lsquo;/g, "'")
    .replace(/&rdquo;|&ldquo;/g, '"')
    .replace(/&ndash;/g, "–")
    .replace(/&mdash;/g, "—")
    .replace(/&bull;/g, "•")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
}

/** Parse "3 days ago", "Just posted", "30+ days ago", "an hour ago" relative to now. */
export function parseRelativeDate(text: string | null | undefined, now = new Date()): Date | null {
  if (!text) return null;
  const t = text.toLowerCase().trim();
  if (/just|today|few (minutes|seconds)|moments? ago/.test(t)) return now;
  if (/yesterday/.test(t)) return new Date(now.getTime() - 86400000);
  const m = t.match(/(\d+|an?|one)\+?\s*(minute|min|hour|hr|day|week|month)s?\s*ago/);
  if (!m) return null;
  const n = /^\d+$/.test(m[1]) ? Number(m[1]) : 1;
  const unit = m[2];
  const ms =
    unit.startsWith("min") ? 60000 : unit.startsWith("h") ? 3600000 : unit === "day" ? 86400000 : unit === "week" ? 604800000 : 2592000000;
  return new Date(now.getTime() - n * ms);
}

export function parseDate(v: unknown): Date | null {
  if (v == null || v === "") return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  if (typeof v === "number") {
    const d = new Date(v < 1e12 ? v * 1000 : v);
    return isNaN(d.getTime()) ? null : d;
  }
  if (typeof v === "string") {
    const rel = parseRelativeDate(v);
    if (rel) return rel;
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export function uniq<T>(arr: T[]): T[] {
  return Array.from(new Set(arr));
}

export function canonicalUrl(url: string): string {
  try {
    const u = new URL(url);
    // Strip common tracking params so the same posting isn't stored twice.
    for (const p of Array.from(u.searchParams.keys())) {
      if (/^(utm_|ref|refid|trk|trackingid|src|source|gh_src|lever-origin|lever-source)/i.test(p)) u.searchParams.delete(p);
    }
    u.hash = "";
    return u.toString();
  } catch {
    return url.trim();
  }
}
