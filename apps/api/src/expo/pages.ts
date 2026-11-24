import { sha256 } from "./util.js";
import { PrivateAddressError, safeFetch } from "./netguard.js";

/**
 * Reads public web pages for Expo — politely and only where allowed (blueprint §3, §22): obeys
 * robots.txt, identifies itself, never logs in or gets past any access control, and caps size and
 * time. Returns the page text, any JSON-LD Event data, its links, and a content hash so unchanged
 * pages aren't read again.
 */
export const USER_AGENT = "NiveshaayExpoBot/1.0 (internal event research; respects robots.txt)";
const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
const MAX_TEXT = 30_000;

export interface FetchedPage {
  url: string;
  finalUrl: string;
  title: string | null;
  description: string | null;
  text: string;
  jsonLdEvents: unknown[];
  links: { url: string; text: string }[];
  contentHash: string;
  contentType: string;
  /** The raw document (for RSS/Atom/sitemap parsing), capped at MAX_BYTES. */
  raw: string;
}

export class PageBlockedError extends Error {}

// ---- robots.txt (cached per host for 6 hours) ----
const robotsCache = new Map<string, { at: number; rules: { allow: boolean; path: string }[] | null }>();

function parseRobots(text: string): { allow: boolean; path: string }[] {
  // Rules for "*" (or our own agent). Groups: consecutive User-agent lines, then rules.
  const lines = text.split(/\r?\n/).map((l) => l.replace(/#.*/, "").trim()).filter(Boolean);
  const rules: { allow: boolean; path: string }[] = [];
  let agents: string[] = [];
  let inRules = false;
  let applies = false;
  for (const line of lines) {
    const [rawKey, ...rest] = line.split(":");
    const key = rawKey.trim().toLowerCase();
    const value = rest.join(":").trim();
    if (key === "user-agent") {
      if (inRules) agents = [];
      inRules = false;
      agents.push(value.toLowerCase());
      applies = agents.some((a) => a === "*" || "niveshaayexpobot".startsWith(a));
    } else if (key === "allow" || key === "disallow") {
      inRules = true;
      if (applies && value) rules.push({ allow: key === "allow", path: value });
    }
  }
  return rules;
}

function robotsAllows(rules: { allow: boolean; path: string }[] | null, path: string): boolean {
  if (!rules) return true;
  let best: { allow: boolean; len: number } | null = null;
  for (const r of rules) {
    const pattern = r.path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$");
    if (new RegExp(`^${pattern}`).test(path) && (!best || r.path.length > best.len || (r.path.length === best.len && r.allow))) {
      best = { allow: r.allow, len: r.path.length };
    }
  }
  return best ? best.allow : true;
}

async function allowedByRobots(u: URL): Promise<boolean> {
  const key = u.origin;
  let entry = robotsCache.get(key);
  if (!entry || Date.now() - entry.at > 6 * 3600_000) {
    let rules: { allow: boolean; path: string }[] | null = null;
    try {
      const res = await safeFetch(`${u.origin}/robots.txt`, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(8000) });
      if (res.ok) rules = parseRobots((await res.text()).slice(0, 200_000));
      // 401/403 on robots.txt: treat the whole site as off limits.
      else if (res.status === 401 || res.status === 403) rules = [{ allow: false, path: "/" }];
    } catch {
      rules = null; // unreachable robots.txt: no rules published
    }
    entry = { at: Date.now(), rules };
    robotsCache.set(key, entry);
  }
  return robotsAllows(entry.rules, u.pathname + u.search);
}

// ---- HTML → text ----
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", rupee: "₹" };
function decode(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

function htmlToText(html: string): string {
  return decode(
    html
      .replace(/<(script|style|noscript|svg|template|iframe)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<\/(p|div|li|h[1-6]|tr|section|article|header|footer|br)\s*>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

function metaContent(html: string, names: string[]): string | null {
  for (const n of names) {
    const m =
      html.match(new RegExp(`<meta[^>]+(?:name|property)=["']${n}["'][^>]*content=["']([^"']+)["']`, "i")) ??
      html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:name|property)=["']${n}["']`, "i"));
    if (m) return decode(m[1]).trim();
  }
  return null;
}

function jsonLdEvents(html: string): unknown[] {
  const out: unknown[] = [];
  const isEvent = (t: unknown) => (Array.isArray(t) ? t : [t]).some((x) => typeof x === "string" && /event$/i.test(x));
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(visit);
    const o = node as Record<string, unknown>;
    if (isEvent(o["@type"])) out.push(o);
    if (o["@graph"]) visit(o["@graph"]);
  };
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      visit(JSON.parse(m[1].trim()));
    } catch {
      /* malformed JSON-LD is common; ignore */
    }
  }
  return out.slice(0, 10);
}

function extractLinks(html: string, base: string): { url: string; text: string }[] {
  const links: { url: string; text: string }[] = [];
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    try {
      const url = new URL(decode(m[1]), base).toString();
      if (!/^https?:/.test(url)) continue;
      links.push({ url, text: htmlToText(m[2]).slice(0, 160) });
    } catch {
      /* bad href */
    }
  }
  return links.slice(0, 400);
}

/** Reads one page, retrying once after a timeout or network error (sites are sometimes slow).
 * Throws PageBlockedError when robots.txt or the site disallows it. */
export async function fetchPage(rawUrl: string): Promise<FetchedPage> {
  try {
    return await fetchPageOnce(rawUrl);
  } catch (err) {
    if (err instanceof PrivateAddressError) throw new PageBlockedError((err as Error).message);
    if (err instanceof PageBlockedError || /answered \d|Not a web page|Only web pages/.test((err as Error).message)) throw err;
    await new Promise((r) => setTimeout(r, 2000));
    return fetchPageOnce(rawUrl);
  }
}

async function fetchPageOnce(rawUrl: string): Promise<FetchedPage> {
  const u = new URL(rawUrl);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("Only web pages can be read");
  if (!(await allowedByRobots(u))) throw new PageBlockedError("This site's robots.txt asks bots not to read this page");

  // safeFetch refuses private/internal addresses and checks every redirect too.
  const res = await safeFetch(u, {
    headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml,application/rss+xml,application/xml;q=0.9,*/*;q=0.5" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status === 401 || res.status === 403) throw new PageBlockedError(`The site refused access (${res.status})`);
  if (!res.ok) throw new Error(`The page answered ${res.status}`);
  const contentType = res.headers.get("content-type") ?? "";
  if (!/(html|xml|text\/plain)/i.test(contentType)) throw new Error(`Not a web page (${contentType || "unknown type"})`);

  // Read at most MAX_BYTES.
  const reader = res.body!.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    chunks.push(value);
    if (size > MAX_BYTES) {
      await reader.cancel();
      break;
    }
  }
  const html = Buffer.concat(chunks).toString("utf8");
  const finalUrl = res.url || u.toString();
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? null)?.replace(/\s+/g, " ").trim() ?? null;
  const text = htmlToText(html).slice(0, MAX_TEXT);

  return {
    url: rawUrl,
    finalUrl,
    title: title ? decode(title) : null,
    description: metaContent(html, ["description", "og:description", "twitter:description"]),
    text,
    jsonLdEvents: jsonLdEvents(html),
    links: extractLinks(html, finalUrl),
    // Hash of the visible text, so cosmetic HTML changes don't count as "changed".
    contentHash: sha256(text),
    contentType,
    raw: html,
  };
}

/** RSS/Atom/sitemap: the item links (and titles where present). */
export function feedLinks(xml: string): { url: string; text: string }[] {
  const out: { url: string; text: string }[] = [];
  for (const item of xml.matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/gi)) {
    const block = item[0];
    const link = block.match(/<link[^>]*>([^<]+)<\/link>/i)?.[1] ?? block.match(/<link[^>]+href=["']([^"']+)["']/i)?.[1];
    const title = block.match(/<title[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i)?.[1] ?? "";
    if (link) out.push({ url: decode(link.trim()), text: decode(title.trim()).slice(0, 160) });
  }
  for (const loc of xml.matchAll(/<loc>([^<]+)<\/loc>/gi)) out.push({ url: decode(loc[1].trim()), text: "" });
  return out.slice(0, 500);
}
