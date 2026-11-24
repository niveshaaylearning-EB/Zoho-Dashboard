import express, { Router, type Request, type Response } from "express";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { env } from "../config/env.js";

/**
 * The only way into the Email tracker engine. Mounted behind requireAuth + requireSection
 * ("EMAIL_TRACKER") in app.ts, so every request here already belongs to a signed-in user who has
 * that section. Forwards to the engine on 127.0.0.1 with its password added server-side — the
 * browser never sees it, and the user's own cookies/headers are not passed on.
 *
 * Within the section: viewing the dashboard and "Update now" are for everyone with access;
 * the engine's admin page (uploading older mail history) is for the admin only.
 */
export const emailTrackerRouter = Router();

// GETs the engine serves, and the POSTs any section user may make. Anything else is refused here,
// before it reaches the engine.
const USER_GET = new Set(["/", "/index.html", "/dash.js", "/data/threads.json", "/data/daily.json", "/status"]);
const USER_POST = new Set(["/admin/refresh"]);
const ADMIN_GET = new Set(["/admin"]);
const ADMIN_POST = new Set(["/admin/seed"]);

const engineAuth = () => `Basic ${Buffer.from(`niveshaay-app:${env.EMAIL_TRACKER_SECRET}`).toString("base64")}`;

emailTrackerRouter.use(
  // History uploads (emails_master.jsonl) can be large; other bodies are tiny or empty.
  express.raw({ type: () => true, limit: "100mb" }),
  asyncHandler(async (req: Request, res: Response) => {
    // Directory-style URL so the page's relative links (data/threads.json, status, …) resolve here.
    if (req.method === "GET" && req.originalUrl.split("?")[0] === req.baseUrl) {
      return res.redirect(301, `${req.baseUrl}/`);
    }
    const path = req.path;
    const isAdmin = req.user!.email === env.ADMIN_EMAIL;
    const allowed =
      req.method === "GET"
        ? USER_GET.has(path) || (isAdmin && ADMIN_GET.has(path))
        : req.method === "POST"
          ? USER_POST.has(path) || (isAdmin && ADMIN_POST.has(path))
          : false;
    if (!allowed) throw new HttpError(ADMIN_GET.has(path) || ADMIN_POST.has(path) ? 403 : 404, "Not found");

    let upstream: globalThis.Response;
    try {
      upstream = await fetch(`http://127.0.0.1:${env.EMAIL_TRACKER_PORT}${path}`, {
        method: req.method,
        headers: {
          Authorization: engineAuth(),
          "X-Dashboard": "1",
          ...(req.method === "POST" ? { "Content-Type": String(req.headers["content-type"] ?? "application/octet-stream") } : {}),
        },
        body: req.method === "POST" && Buffer.isBuffer(req.body) && req.body.length > 0 ? new Uint8Array(req.body) : undefined,
        signal: AbortSignal.timeout(120_000),
      });
    } catch {
      throw new HttpError(503, "The Email tracker is starting up or unavailable — try again in a minute.");
    }

    res.status(upstream.status);
    for (const h of ["content-type", "cache-control", "content-security-policy", "x-content-type-options", "referrer-policy"]) {
      const v = upstream.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    res.send(Buffer.from(await upstream.arrayBuffer()));
  }),
);
