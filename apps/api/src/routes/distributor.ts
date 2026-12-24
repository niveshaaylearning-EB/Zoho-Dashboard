import http from "node:http";
import { Router, type Request, type Response } from "express";
import { eq } from "drizzle-orm";
import { db, users } from "@crm/db";
import { asyncHandler } from "../lib/asyncHandler.js";
import { decodedEnginePath } from "../lib/enginePath.js";
import { env } from "../config/env.js";

/**
 * The only way into the Distributor section. Mounted at /distributor-app behind requireAuth +
 * requireSection("DISTRIBUTOR") (app.ts), so every request here is from a signed-in user who has
 * the section. Streams to the engine on 127.0.0.1:
 *   /distributor-app/api/*  -> its FastAPI server, with DISTRIBUTOR_SECRET + who the user is
 *   /distributor-app/*      -> its screens (GET/HEAD only)
 * The browser's own cookies and Authorization header are never passed on. Inside the section,
 * what each person can do is the Distributor's own role (admin/manager/compliance/rm/viewer).
 */
export const distributorRouter = Router();

// The engine's own sign-in and access-request endpoints are replaced by this app's login and its
// Access requests page; its public endpoints (unsubscribe links, attachment links for WhatsApp)
// are not served through a signed-in route. Checked against the path as the engine will decode it
// (lib/enginePath.ts), so "%70ublic" can't walk round it.
// /hub-assistant: the dashboard assistant's lookups — only this API calls them (assistant/sources.ts).
const BLOCKED_API = [/^\/auth\/otp(\/|$)/i, /^\/auth\/access-request/i, /^\/auth\/whatsapp(\/|$)/i, /^\/admin\/access-requests/i, /^\/public(\/|$)/i, /^\/hub-assistant(\/|$)/i];

const PASS_REQUEST = ["content-type", "content-length", "accept"];
const PASS_RESPONSE = ["content-type", "content-length", "content-encoding", "content-disposition", "cache-control", "etag", "last-modified", "location", "vary"];

function forward(req: Request, res: Response, port: number, path: string, extraHeaders: Record<string, string>, opts: { framed: boolean }) {
  const headers: Record<string, string> = { ...extraHeaders };
  for (const h of PASS_REQUEST) {
    const v = req.headers[h];
    if (typeof v === "string") headers[h] = v;
  }
  if (typeof req.headers["accept-encoding"] === "string") headers["accept-encoding"] = req.headers["accept-encoding"];

  const upstream = http.request(
    { host: "127.0.0.1", port, method: req.method, path, headers, timeout: 300_000 },
    (up) => {
      res.status(up.statusCode ?? 502);
      for (const h of PASS_RESPONSE) {
        const v = up.headers[h];
        if (v !== undefined) res.setHeader(h, v as string);
      }
      res.setHeader("X-Content-Type-Options", "nosniff");
      // Only this app may show the Distributor inside a frame.
      if (opts.framed) res.setHeader("Content-Security-Policy", `frame-ancestors ${env.WEB_ORIGIN}`);
      up.pipe(res);
    },
  );
  upstream.on("timeout", () => upstream.destroy(new Error("timeout")));
  upstream.on("error", () => {
    if (!res.headersSent) res.status(503).json({ error: "The Distributor is starting up or unavailable — try again in a minute." });
    else res.end();
  });
  req.pipe(upstream);
}

// /distributor-app/api/* -> engine /api/*
distributorRouter.use(
  "/api",
  asyncHandler(async (req: Request, res: Response) => {
    const apiPath = req.path;
    const decoded = decodedEnginePath(apiPath);
    if (decoded === null || BLOCKED_API.some((re) => re.test(decoded))) return res.status(404).json({ detail: "Not found" });
    const [u] = await db.select({ name: users.name, phone: users.whatsappPhone }).from(users).where(eq(users.id, req.user!.id)).limit(1);
    const query = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "";
    forward(
      req,
      res,
      env.DISTRIBUTOR_API_PORT,
      `/api${apiPath}${query}`,
      {
        "X-Internal-Secret": env.DISTRIBUTOR_SECRET,
        "X-User-Email": req.user!.email,
        // URL-encoded: header values must be plain ASCII; the engine decodes it.
        "X-User-Name": encodeURIComponent(u?.name ?? req.user!.name),
        ...(u?.phone ? { "X-User-Phone": u.phone } : {}),
        "X-User-Admin": req.user!.email === env.ADMIN_EMAIL ? "1" : "0",
      },
      { framed: false },
    );
  }),
);

// Everything else under /distributor-app -> the screens (built with basePath /distributor-app).
distributorRouter.use((req: Request, res: Response) => {
  if (req.method !== "GET" && req.method !== "HEAD") return res.status(405).end();
  forward(req, res, env.DISTRIBUTOR_WEB_PORT, req.originalUrl, {}, { framed: true });
});
