import "server-only";

export const USER_AGENT =
  process.env.CRAWLER_USER_AGENT || "PersonalJobSearchAssistant/1.0 (single-user job search tool; respects robots.txt)";

const lastHit = new Map<string, number>();
const HOST_DELAY_MS = 1000;

async function pace(url: string) {
  const host = new URL(url).host;
  const prev = lastHit.get(host) ?? 0;
  const wait = prev + HOST_DELAY_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastHit.set(host, Date.now());
}

export class HttpError extends Error {
  constructor(
    message: string,
    public status?: number,
  ) {
    super(message);
  }
}

export async function politeFetch(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  await pace(url);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), init.timeoutMs ?? 20000);
  try {
    return await fetch(url, {
      ...init,
      signal: ctrl.signal,
      redirect: "follow",
      headers: { "User-Agent": USER_AGENT, Accept: "application/json, text/html;q=0.9, */*;q=0.5", ...(init.headers ?? {}) },
      cache: "no-store",
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw new HttpError(`Timed out fetching ${new URL(url).host}`);
    throw new HttpError(`Network error fetching ${new URL(url).host}: ${(err as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchJson<T = unknown>(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const res = await politeFetch(url, init);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new HttpError(`HTTP ${res.status} from ${new URL(url).host}${body ? `: ${body.slice(0, 200)}` : ""}`, res.status);
  }
  return (await res.json()) as T;
}

/* ------------------------------- robots.txt ------------------------------- */

const robotsCache = new Map<string, { rules: { allow: boolean; path: string }[]; at: number }>();

function parseRobots(txt: string) {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = [];
  let cur: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const rawLine of txt.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const field = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (field === "user-agent") {
      if (!cur || !lastWasAgent) {
        cur = { agents: [], rules: [] };
        groups.push(cur);
      }
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (!cur) continue;
      if (field === "disallow" && value) cur.rules.push({ allow: false, path: value });
      if (field === "allow" && value) cur.rules.push({ allow: true, path: value });
    }
  }
  const ua = USER_AGENT.toLowerCase();
  const specific = groups.find((g) => g.agents.some((a) => a !== "*" && ua.includes(a)));
  const star = groups.find((g) => g.agents.includes("*"));
  return (specific ?? star)?.rules ?? [];
}

function ruleMatches(path: string, rule: string) {
  const re = new RegExp(
    "^" +
      rule
        .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, ".*")
        .replace(/\\\$$/, "$"),
  );
  return re.test(path);
}

/** True if robots.txt permits fetching this URL (missing/unreadable robots.txt = allowed). */
export async function robotsAllowed(url: string): Promise<boolean> {
  const u = new URL(url);
  const origin = u.origin;
  let entry = robotsCache.get(origin);
  if (!entry || Date.now() - entry.at > 6 * 3600 * 1000) {
    let rules: { allow: boolean; path: string }[] = [];
    try {
      const res = await politeFetch(`${origin}/robots.txt`, { timeoutMs: 10000, headers: { Accept: "text/plain" } });
      if (res.ok) rules = parseRobots(await res.text());
    } catch {
      rules = [];
    }
    entry = { rules, at: Date.now() };
    robotsCache.set(origin, entry);
  }
  const path = u.pathname + u.search;
  let best: { allow: boolean; len: number } | null = null;
  for (const r of entry.rules) {
    if (ruleMatches(path, r.path) && (!best || r.path.length > best.len)) best = { allow: r.allow, len: r.path.length };
  }
  return best ? best.allow : true;
}
