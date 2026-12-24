import http from "node:http";
import { eq } from "drizzle-orm";
import { db, users } from "@crm/db";
import type { SectionKey } from "@crm/shared";
import { env } from "../config/env.js";
import { syncCrmTeam } from "../routes/crm.js";
import { ToolInputError, type AskUser, type Catalog, type Source } from "./types.js";

/**
 * The assistant's lookups for the sections that run as their own engines (CRM, Business analysis,
 * Email tracker, Distributor). Each engine serves GET {base}/catalog and POST {base}/run on
 * 127.0.0.1 only, behind the same password and "who is asking" headers its screens get from this
 * API, so a lookup sees exactly what that person sees in the section. Browsers can't reach these
 * paths: the section proxies block /hub-assistant (the Email tracker's proxy is an allowlist).
 */

const MAX_BODY = 2_000_000;

function call(port: number, method: "GET" | "POST", path: string, headers: Record<string, string>, body?: unknown, timeoutMs = 30_000): Promise<{ status: number; json: unknown }> {
  const data = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers: { accept: "application/json", ...headers, ...(data ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(data)) } : {}) },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > MAX_BODY) req.destroy(new Error("answer too large"));
          else chunks.push(c);
        });
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json: unknown = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = { detail: text.slice(0, 300) };
          }
          resolve({ status: res.statusCode ?? 502, json });
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", reject);
    req.end(data);
  });
}

const detailOf = (json: unknown) => {
  const d = (json as { detail?: unknown } | null)?.detail;
  return typeof d === "string" ? d : d ? JSON.stringify(d).slice(0, 500) : "";
};

async function displayName(user: AskUser) {
  const [u] = await db.select({ name: users.name, phone: users.whatsappPhone }).from(users).where(eq(users.id, user.id)).limit(1);
  return { name: encodeURIComponent(u?.name ?? user.name), phone: u?.phone ?? null };
}

function engineSource(opts: {
  section: SectionKey;
  label: string;
  prefix: string;
  enabled: () => boolean;
  port: () => number;
  base: string;
  headers: (user: AskUser) => Promise<Record<string, string>>;
  before?: () => Promise<void>;
}): Source {
  return {
    section: opts.section,
    label: opts.label,
    prefix: opts.prefix,
    async catalog(user) {
      if (!opts.enabled()) throw new Error(`${opts.label} is switched off on this server`);
      await opts.before?.();
      const { status, json } = await call(opts.port(), "GET", `${opts.base}/catalog`, await opts.headers(user));
      if (status !== 200) throw new Error(`${opts.label} catalog: HTTP ${status} ${detailOf(json)}`);
      const c = json as Catalog;
      if (typeof c?.brief !== "string" || !Array.isArray(c.tools)) throw new Error(`${opts.label} catalog: unexpected answer`);
      return { brief: c.brief, tools: c.tools.filter((t) => typeof t?.name === "string" && /^[a-z0-9_]{1,40}$/.test(t.name)) };
    },
    async run(user, tool, input) {
      const { status, json } = await call(opts.port(), "POST", `${opts.base}/run`, await opts.headers(user), { tool, input }, 60_000);
      if (status === 200) return (json as { result?: unknown })?.result ?? json;
      if (status === 400 || status === 404 || status === 422) throw new ToolInputError(detailOf(json) || `HTTP ${status}`);
      throw new Error(`${opts.label} lookup failed: HTTP ${status} ${detailOf(json)}`.trim());
    },
  };
}

const isAdminHeader = (user: AskUser) => (user.isAdmin ? "1" : "0");

export const crmSource = engineSource({
  section: "CRM",
  label: "CRM",
  prefix: "crm",
  enabled: () => env.CRM_ENABLED,
  port: () => env.CRM_API_PORT,
  base: "/api/hub-assistant",
  // The CRM decides who sees which leads from its team list, so make sure it's current first.
  before: () => syncCrmTeam(),
  headers: async (user) => ({
    "X-Internal-Secret": env.CRM_SECRET,
    "X-User-Email": user.email,
    "X-User-Name": (await displayName(user)).name,
    "X-User-Admin": isAdminHeader(user),
  }),
});

export const businessSource = engineSource({
  section: "BUSINESS_ANALYSIS",
  label: "Business analysis",
  prefix: "biz",
  enabled: () => env.BUSINESS_ENABLED,
  port: () => env.BUSINESS_API_PORT,
  base: "/api/hub-assistant",
  headers: async (user) => ({
    "X-Internal-Secret": env.BUSINESS_SECRET,
    "X-User-Email": user.email,
    "X-User-Name": (await displayName(user)).name,
    "X-User-Admin": isAdminHeader(user),
  }),
});

export const distributorSource = engineSource({
  section: "DISTRIBUTOR",
  label: "Distributor",
  prefix: "dist",
  enabled: () => env.DISTRIBUTOR_ENABLED,
  port: () => env.DISTRIBUTOR_API_PORT,
  base: "/api/hub-assistant",
  headers: async (user) => {
    const { name, phone } = await displayName(user);
    return {
      "X-Internal-Secret": env.DISTRIBUTOR_SECRET,
      "X-User-Email": user.email,
      "X-User-Name": name,
      ...(phone ? { "X-User-Phone": phone } : {}),
      "X-User-Admin": isAdminHeader(user),
    };
  },
});

export const emailTrackerSource = engineSource({
  section: "EMAIL_TRACKER",
  label: "Email tracker",
  prefix: "mail",
  enabled: () => env.EMAIL_TRACKER_ENABLED,
  port: () => env.EMAIL_TRACKER_PORT,
  // The Email tracker's browser proxy is an allowlist (routes/emailTracker.ts), so this path is
  // never reachable from a browser.
  base: "/api/hub-assistant",
  headers: async () => ({
    Authorization: `Basic ${Buffer.from(`niveshaay-app:${env.EMAIL_TRACKER_SECRET}`).toString("base64")}`,
    "X-Dashboard": "1",
  }),
});
