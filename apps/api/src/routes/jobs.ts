import http from "node:http";
import { Router, type NextFunction, type Request, type Response } from "express";
import { asyncHandler } from "../lib/asyncHandler.js";
import { decodedEnginePath } from "../lib/enginePath.js";
import { env } from "../config/env.js";
import { isJobsOwner } from "../config/jobsOwner.js";

/**
 * The only way into the Jobs section — PRIVATE TO JOBS_OWNER_EMAIL (config/jobsOwner.ts) ONLY.
 * Mounted at /jobs-app (app.ts) behind requireAuth + requireJobsOwner, so every request here is
 * from the signed-in owner; everyone else, other admins included, gets 404 Not found.
 *
 * Everything under /jobs-app is streamed to the Jobs engine on 127.0.0.1 (a Next.js app built with
 * basePath /jobs-app: pages, server actions, downloads and its files), with JOBS_SECRET + the
 * owner's e-mail. The browser's cookies and Authorization header are never passed on, and the
 * engine can't set cookies here.
 */
export const jobsRouter = Router();

/** 404 for anyone but the Jobs owner — the same answer as an address that doesn't exist. */
export const requireJobsOwner = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  if (!(await isJobsOwner(req.user))) return res.status(404).type("text/plain").send("Not found");
  next();
});

/**
 * A page inside the Jobs frame whose session has lapsed: instead of requireAuth's bare JSON, a page
 * that tells the app around it (WEB_ORIGIN only) to send the person to sign-in.
 */
export function framedSignIn(req: Request, res: Response, next: NextFunction) {
  const dest = req.headers["sec-fetch-dest"];
  if (dest === "iframe" || dest === "document") {
    const json = res.json.bind(res);
    res.json = (body?: unknown) => {
      if (res.statusCode !== 401) return json(body);
      const origin = JSON.stringify(env.WEB_ORIGIN).replace(/</g, "\\u003c");
      res.setHeader("Content-Security-Policy", `frame-ancestors ${env.WEB_ORIGIN}`);
      res.type("html").send(
        `<!doctype html><meta charset="utf-8"><title>Signed out</title><p style="font-family:sans-serif">Your session has ended. Sign in again.</p>` +
          `<script>try{parent.postMessage({type:"niveshaay-jobs-auth",status:401},${origin})}catch(e){}</script>`,
      );
      return res;
    };
  }
  next();
}

// Its own password login and the cron endpoints (CRON_SECRET, for outside schedulers) are never
// reachable from a browser; the scheduler inside the engine needs neither. Checked against the path
// as the engine will decode it (lib/enginePath.ts), so "/%61pi/cron" can't walk round it.
const BLOCKED = [/^\/login(\/|$)/i, /^\/api\/auth(\/|$)/i, /^\/api\/cron(\/|$)/i];

// Request headers never passed on: hop-by-hop ones, the browser's credentials, and anything the
// engine could mistake for a statement from this API (who the user is, internal Next.js headers).
const DROP_REQUEST = new Set([
  "host", "connection", "keep-alive", "proxy-connection", "proxy-authorization", "te", "trailer", "transfer-encoding",
  "upgrade", "cookie", "authorization", "forwarded", "x-real-ip",
]);
const DROP_REQUEST_PREFIX = ["x-internal-", "x-user-", "x-forwarded-", "x-middleware-", "x-invoke-", "x-nextjs-"];
// Response headers never passed back: hop-by-hop ones, cookies (the engine has no say over this
// API's cookies, its session included) and framing rules (set here instead).
const DROP_RESPONSE = new Set([
  "connection", "keep-alive", "transfer-encoding", "set-cookie", "x-powered-by", "content-security-policy", "x-frame-options",
]);

const UNAVAILABLE = "Jobs is starting up or unavailable — try again in a minute.";

jobsRouter.use((req: Request, res: Response) => {
  const decoded = decodedEnginePath(req.path);
  if (decoded === null || BLOCKED.some((re) => re.test(decoded))) return res.status(404).type("text/plain").send("Not found");

  const headers: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined || DROP_REQUEST.has(k) || DROP_REQUEST_PREFIX.some((p) => k.startsWith(p))) continue;
    headers[k] = v;
  }
  const host = req.headers.host ?? `127.0.0.1:${env.PORT}`;
  // The browser's own address, so the engine's server-action check (Origin must match the host)
  // and any absolute redirects use it.
  headers.host = host;
  headers["x-forwarded-host"] = host;
  headers["x-forwarded-proto"] = req.protocol;
  headers["x-internal-secret"] = env.JOBS_SECRET;
  headers["x-user-email"] = req.user!.email.trim().toLowerCase();

  const upstream = http.request(
    // basePath is /jobs-app, so the address goes on unchanged.
    { host: "127.0.0.1", port: env.JOBS_PORT, method: req.method, path: req.originalUrl, headers, timeout: 15 * 60_000 },
    (up) => {
      res.status(up.statusCode ?? 502);
      res.removeHeader("X-Powered-By");
      for (const [k, v] of Object.entries(up.headers)) if (v !== undefined && !DROP_RESPONSE.has(k)) res.setHeader(k, v);
      // Only this app may show Jobs inside a frame.
      res.setHeader("Content-Security-Policy", `frame-ancestors ${env.WEB_ORIGIN}`);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "same-origin");
      up.pipe(res);
    },
  );
  upstream.on("timeout", () => upstream.destroy(new Error("timeout")));
  upstream.on("error", () => {
    if (!res.headersSent) res.status(503).type("text/plain").send(UNAVAILABLE);
    else res.end();
  });
  // The browser went away (closed the tab, navigated): stop the engine's work for it too.
  res.on("close", () => {
    if (!res.writableFinished) upstream.destroy();
  });
  req.pipe(upstream);
});
