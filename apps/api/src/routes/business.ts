import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import express, { Router, type Request, type Response } from "express";
import { eq } from "drizzle-orm";
import { db, users } from "@crm/db";
import { asyncHandler } from "../lib/asyncHandler.js";
import { decodedEnginePath } from "../lib/enginePath.js";
import { BUSINESS_DIST } from "../lib/businessEngine.js";
import { env } from "../config/env.js";

/**
 * The only way into the Business analysis section. Mounted at /business-app behind requireAuth +
 * requireSection("BUSINESS_ANALYSIS") (app.ts), so every request here is from a signed-in user who
 * has the section.
 *   /business-app/api/*  -> the section's FastAPI server on 127.0.0.1, with BUSINESS_SECRET + who the user is
 *   /business-app/*      -> its screens (a static build), GET/HEAD only
 * The browser's own cookies and Authorization header are never passed on. The admin (ADMIN_EMAIL) is
 * the section's admin; everyone else gets the role their Analyser account has (or viewer).
 */
export const businessRouter = Router();

// Engine-to-engine endpoints are never reachable from a browser. Checked against the path as the
// engine will decode it (lib/enginePath.ts), so "%69nternal" can't walk round it.
// /hub-assistant: the dashboard assistant's lookups — only this API calls them (assistant/sources.ts).
const BLOCKED_API = [/^\/internal(\/|$)/i, /^\/hub-assistant(\/|$)/i];

const PASS_REQUEST = ["content-type", "content-length", "content-encoding", "accept", "accept-encoding", "if-none-match", "x-file-name"];
const PASS_RESPONSE = [
  "content-type", "content-length", "content-encoding", "content-disposition", "cache-control", "etag", "last-modified", "vary",
  "x-rows-bytes", "x-session-id",
];

const UNAVAILABLE = { detail: "Business analysis is starting up or unavailable — try again in a minute." };

// ---- /business-app/api/* -> engine /api/* ----

businessRouter.use(
  "/api",
  asyncHandler(async (req: Request, res: Response) => {
    const apiPath = req.path;
    const decoded = decodedEnginePath(apiPath);
    if (decoded === null || BLOCKED_API.some((re) => re.test(decoded))) return res.status(404).json({ detail: "Not found" });
    const [u] = await db.select({ name: users.name }).from(users).where(eq(users.id, req.user!.id)).limit(1);
    const query = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "";

    const headers: Record<string, string> = {
      "X-Internal-Secret": env.BUSINESS_SECRET,
      "X-User-Email": req.user!.email,
      // URL-encoded: header values must be plain ASCII; the engine decodes it.
      "X-User-Name": encodeURIComponent(u?.name ?? req.user!.name),
      "X-User-Admin": req.user!.email === env.ADMIN_EMAIL ? "1" : "0",
      // For the section's audit log: the client address as this API sees it (trust proxy settings).
      "X-Forwarded-For": req.ip ?? "",
    };
    for (const h of PASS_REQUEST) {
      const v = req.headers[h];
      if (typeof v === "string") headers[h] = v;
    }
    // An upload (the whole merged dataset, gzip-compressed, ~25 MB) can take many minutes on an
    // office line; everything else is quick. The timeout is for an idle socket, not the whole request.
    const isUpload = req.method === "POST" && /^\/data\/upload\/?$/i.test(decoded);
    const upstream = http.request(
      {
        host: "127.0.0.1",
        port: env.BUSINESS_API_PORT,
        method: req.method,
        path: `/api${apiPath}${query}`,
        headers,
        timeout: isUpload ? 20 * 60_000 : 5 * 60_000,
      },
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
      if (!res.headersSent) res.status(503).json(UNAVAILABLE);
      else res.end();
    });
    // The browser gave up (closed the tab, cancelled the upload): stop the engine's side too.
    res.on("close", () => {
      if (!res.writableFinished) upstream.destroy();
    });
    req.pipe(upstream);
  }),
);

// ---- Everything else under /business-app -> the screens (built with base /business-app/) ----

businessRouter.use((req: Request, res: Response, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return res.status(405).end();
  res.setHeader("X-Content-Type-Options", "nosniff");
  // Only this app may show the section inside a frame.
  res.setHeader("Content-Security-Policy", `frame-ancestors ${env.WEB_ORIGIN}`);
  next();
});

// The build writes name.br / name.gz beside each script and style (services/business/frontend/vite.config.js):
// sent instead of the plain file to a browser that accepts them. The path stays inside assets/.
const BUSINESS_ASSETS = path.join(BUSINESS_DIST, "assets");
const PRECOMPRESSED_TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};
businessRouter.use("/assets", (req: Request, res: Response, next) => {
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
    const file = path.join(BUSINESS_ASSETS, name + ext);
    if (!fs.existsSync(file)) continue;
    res.setHeader("Content-Type", type);
    res.setHeader("Content-Encoding", encoding);
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    return res.sendFile(file);
  }
  next();
});

// Fingerprinted files (assets/*) never change; everything else is checked on every load.
businessRouter.use(
  express.static(BUSINESS_DIST, {
    index: false,
    setHeaders: (res, file) =>
      res.setHeader("Cache-Control", file.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache"),
  }),
);

// Any other address is a screen of the single-page app.
businessRouter.use((req: Request, res: Response) => {
  const index = path.join(BUSINESS_DIST, "index.html");
  if (path.extname(req.path) || !fs.existsSync(index)) {
    return res.status(404).send(fs.existsSync(index) ? "Not found" : "The Business analysis screens are not built yet.");
  }
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(index);
});
