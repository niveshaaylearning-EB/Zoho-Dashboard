import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import express, { Router, type Request, type Response } from "express";
import { eq } from "drizzle-orm";
import { db, users } from "@crm/db";
import { asyncHandler } from "../lib/asyncHandler.js";
import { decodedEnginePath } from "../lib/enginePath.js";
import { CRM_DIST } from "../lib/crmEngine.js";
import { env } from "../config/env.js";

/**
 * The only way into the CRM section. Mounted at /crm-app behind requireAuth + requireSection("CRM")
 * (app.ts), so every request here is from a signed-in user who has the section.
 *   /crm-app/api/*  -> the CRM's FastAPI server on 127.0.0.1, with CRM_SECRET + who the user is
 *   /crm-app/*      -> its screens (a static build), GET/HEAD only
 * The browser's own cookies and Authorization header are never passed on. Inside the section, the
 * admin (ADMIN_EMAIL) sees every lead; everyone else is an RM who sees their own and shared leads.
 */
export const crmRouter = Router();

// The CRM's own login, its WhatsApp webhook (token-based, for a public address) and the team sync
// (this API only) are never reachable from a browser. Checked against the path as the engine will
// decode it (lib/enginePath.ts), so "%69nternal" can't walk round it.
// The AIF CRM's lead drop and ping come in only through /api/partner (routes/partner.ts), and website form
// submissions only through /api/webhooks/zoho-forms (routes/zohoForms.ts), never from here.
// /hub-assistant: the dashboard assistant's lookups — only this API calls them (assistant/sources.ts).
const BLOCKED_API = [/^\/auth\/(send-otp|verify-otp)(\/|$)/i, /^\/webhooks(\/|$)/i, /^\/internal(\/|$)/i, /^\/partner\/(leads|ping)(\/|$)/i, /^\/website-leads\/intake(\/|$)/i, /^\/hub-assistant(\/|$)/i];

const PASS_REQUEST = ["content-type", "content-length", "accept", "accept-encoding"];
const PASS_RESPONSE = ["content-type", "content-length", "content-encoding", "content-disposition", "cache-control", "etag", "last-modified", "vary"];

// ---- The CRM team = the admin + everyone approved with the CRM section ----

let lastTeam = "";

async function crmTeam() {
  const rows = await db
    .select({ email: users.email, name: users.name, status: users.status, sections: users.sections, phone: users.whatsappPhone, verified: users.phoneVerifiedAt })
    .from(users);
  return rows
    .filter((u) => u.status === "APPROVED" && (u.email === env.ADMIN_EMAIL || (u.sections ?? []).includes("CRM")))
    .map((u) => ({
      email: u.email,
      name: u.name,
      admin: u.email === env.ADMIN_EMAIL,
      // Reminders and leads-by-WhatsApp only ever use a number the person has confirmed.
      mobile: u.verified ? u.phone : null,
    }))
    .sort((a, b) => a.email.localeCompare(b.email));
}

/** Sends the team to the engine when it has changed since the last successful send. */
export async function syncCrmTeam(): Promise<void> {
  const body = JSON.stringify({ members: await crmTeam() });
  if (body === lastTeam) return;
  await new Promise<void>((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: env.CRM_API_PORT,
        method: "POST",
        path: "/api/internal/team",
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), "X-Internal-Secret": env.CRM_SECRET },
        timeout: 15_000,
      },
      (res) => {
        res.resume();
        res.on("end", () => (res.statusCode === 200 ? resolve() : reject(new Error(`team sync: HTTP ${res.statusCode}`))));
      },
    );
    req.on("timeout", () => req.destroy(new Error("team sync: timeout")));
    req.on("error", reject);
    req.end(body);
  });
  lastTeam = body;
}

// A change on Access requests reaches the CRM on the next visit; this also catches it meanwhile
// (WhatsApp reminders go to the numbers in the team list even when nobody has the CRM open).
setInterval(() => void syncCrmTeam().catch(() => {}), 10 * 60_000).unref();

// ---- /crm-app/api/* -> engine /api/* ----

crmRouter.use(
  "/api",
  asyncHandler(async (req: Request, res: Response) => {
    const apiPath = req.path;
    const decoded = decodedEnginePath(apiPath);
    if (decoded === null || BLOCKED_API.some((re) => re.test(decoded))) return res.status(404).json({ detail: "Not found" });
    try {
      await syncCrmTeam();
    } catch {
      return res.status(503).json({ detail: "The CRM is starting up or unavailable — try again in a minute." });
    }
    const [u] = await db.select({ name: users.name }).from(users).where(eq(users.id, req.user!.id)).limit(1);
    const query = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "";

    const headers: Record<string, string> = {
      "X-Internal-Secret": env.CRM_SECRET,
      "X-User-Email": req.user!.email,
      // URL-encoded: header values must be plain ASCII; the engine decodes it.
      "X-User-Name": encodeURIComponent(u?.name ?? req.user!.name),
      "X-User-Admin": req.user!.email === env.ADMIN_EMAIL ? "1" : "0",
    };
    for (const h of PASS_REQUEST) {
      const v = req.headers[h];
      if (typeof v === "string") headers[h] = v;
    }
    const upstream = http.request(
      { host: "127.0.0.1", port: env.CRM_API_PORT, method: req.method, path: `/api${apiPath}${query}`, headers, timeout: 300_000 },
      (up) => {
        res.status(up.statusCode ?? 502);
        for (const h of PASS_RESPONSE) {
          const v = up.headers[h];
          if (v !== undefined) res.setHeader(h, v as string);
        }
        res.setHeader("X-Content-Type-Options", "nosniff");
        up.pipe(res);
      },
    );
    upstream.on("timeout", () => upstream.destroy(new Error("timeout")));
    upstream.on("error", () => {
      if (!res.headersSent) res.status(503).json({ detail: "The CRM is starting up or unavailable — try again in a minute." });
      else res.end();
    });
    req.pipe(upstream);
  }),
);

// ---- Everything else under /crm-app -> the screens (built with base /crm-app/) ----

crmRouter.use((req: Request, res: Response, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return res.status(405).end();
  res.setHeader("X-Content-Type-Options", "nosniff");
  // Only this app may show the CRM inside a frame.
  res.setHeader("Content-Security-Policy", `frame-ancestors ${env.WEB_ORIGIN}`);
  next();
});

// The build writes name.br / name.gz beside each script and style (services/crm/frontend/vite.config.js):
// sent instead of the plain file to a browser that accepts them, ~4x smaller. The path stays inside assets/.
const CRM_ASSETS = path.join(CRM_DIST, "assets");
const PRECOMPRESSED_TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};
crmRouter.use("/assets", (req: Request, res: Response, next) => {
  const type = PRECOMPRESSED_TYPES[path.extname(req.path)];
  if (!type) return next();
  let name: string;
  try {
    name = decodeURIComponent(req.path).replace(/^\/+/, "");
  } catch {
    return next();
  }
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return next();   // a plain file name: no folders, no ..
  const accepted = String(req.headers["accept-encoding"] || "").toLowerCase();
  res.setHeader("Vary", "Accept-Encoding");
  for (const [encoding, ext] of [["br", ".br"], ["gzip", ".gz"]] as const) {
    if (!accepted.split(",").some((part) => part.trim().split(";")[0] === encoding && !/;\s*q=0(\.0*)?\s*$/.test(part.trim()))) continue;
    const file = path.join(CRM_ASSETS, name + ext);
    if (!fs.existsSync(file)) continue;
    res.setHeader("Content-Type", type);
    res.setHeader("Content-Encoding", encoding);
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    return res.sendFile(file);
  }
  next();
});

// Fingerprinted files (assets/*) never change; everything else is checked on every load.
crmRouter.use(
  express.static(CRM_DIST, {
    index: false,
    setHeaders: (res, file) =>
      res.setHeader("Cache-Control", file.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache"),
  }),
);

// Any other address is a screen of the single-page app (/crm-app/meetings, …).
crmRouter.use((req: Request, res: Response) => {
  const index = path.join(CRM_DIST, "index.html");
  if (path.extname(req.path) || !fs.existsSync(index)) {
    return res.status(404).send(fs.existsSync(index) ? "Not found" : "The CRM screens are not built yet.");
  }
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(index);
});
