import crypto from "node:crypto";
import http from "node:http";
import express, { Router, type NextFunction, type Request, type Response } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { env } from "../config/env.js";

/**
 * Website form submissions, in real time: every Zoho Form on the website posts here and the
 * submission lands on the CRM's Website Leads page (services/crm, routers/website_leads.py).
 *
 *   POST /api/webhooks/zoho-forms[?form=<form id>&form_name=<name>]
 *        body: JSON object (or form-encoded), at most 256 KB
 *        secret: header X-Webhook-Secret: <secret>   (or Authorization: Bearer <secret>,
 *                or ?key=<secret> when the sender cannot set headers)
 *
 * No dashboard sign-in (Zoho's servers have none), so it is locked down instead: the secret is
 * checked here in constant time before the body is read (and again by the CRM engine), wrong
 * secrets are rate-limited per address, the body is capped, and nothing else is reachable through
 * it. The secret is the CRM engine's own setting (CRM_ENV_ZOHO_FORMS_WEBHOOK_SECRET); with no
 * secret of 32+ characters the webhook answers 503 and stores nothing.
 */
export const zohoFormsRouter = Router();

const MIN_SECRET = 32;

function webhookSecret(): string {
  return (process.env.CRM_ENV_ZOHO_FORMS_WEBHOOK_SECRET ?? "").trim();
}

function suppliedSecret(req: Request): string {
  const h = req.headers["x-webhook-secret"];
  if (typeof h === "string" && h.trim()) return h.trim();
  const auth = req.headers.authorization;
  if (typeof auth === "string" && /^bearer\s+/i.test(auth)) return auth.replace(/^bearer\s+/i, "").trim();
  const q = req.query.key;
  return typeof q === "string" ? q.trim() : "";
}

function secretMatches(supplied: string): boolean {
  const secret = webhookSecret();
  if (secret.length < MIN_SECRET || !supplied) return false;
  // Hash both sides first so the comparison takes the same time whatever the lengths.
  const a = crypto.createHash("sha256").update(secret).digest();
  const b = crypto.createHash("sha256").update(supplied).digest();
  return crypto.timingSafeEqual(a, b);
}

// Zoho sends from a few shared addresses, so the overall cap is generous; wrong secrets are not.
const allLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 1000,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ""),
  standardHeaders: true,
  legacyHeaders: false,
  message: { detail: "Too many requests" },
});
const badSecretLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 30,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.statusCode !== 401,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ""),
  standardHeaders: true,
  legacyHeaders: false,
  message: { detail: "Too many requests" },
});

function requireSecret(req: Request, res: Response, next: NextFunction) {
  if (webhookSecret().length < MIN_SECRET) {
    console.warn("[zoho-forms] submission refused: the webhook secret is not set up (CRM_ENV_ZOHO_FORMS_WEBHOOK_SECRET)");
    return res.status(503).json({ detail: "The webhook is not set up yet." });
  }
  if (!secretMatches(suppliedSecret(req))) {
    console.warn(`[zoho-forms] submission refused: wrong or missing secret (from ${req.ip ?? "?"})`);
    return res.status(401).json({ detail: "Invalid webhook secret" });
  }
  next();
}

const BODY_TYPES = ["application/json", "application/x-www-form-urlencoded", "text/json"];

zohoFormsRouter.post(
  "/",
  allLimiter,
  badSecretLimiter,
  requireSecret,
  express.raw({ type: BODY_TYPES, limit: "256kb" }),
  (req: Request, res: Response) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(415).json({ detail: "Send the submission as JSON (or form-encoded fields)" });
    }
    // Only the form's id / name travel on to the engine; never the key.
    const params = new URLSearchParams();
    for (const k of ["form", "form_name"]) {
      const v = req.query[k];
      if (typeof v === "string" && v.trim()) params.set(k, v.trim().slice(0, 200));
    }
    const qs = params.toString();
    const contentType = String(req.headers["content-type"] ?? "application/json").split(";")[0].trim().toLowerCase();
    const upstream = http.request(
      {
        host: "127.0.0.1",
        port: env.CRM_API_PORT,
        method: "POST",
        path: `/api/website-leads/intake${qs ? `?${qs}` : ""}`,
        headers: {
          "X-Internal-Secret": env.CRM_SECRET,
          "X-Webhook-Secret": suppliedSecret(req),
          "content-type": contentType === "text/json" ? "application/json" : contentType,
          "content-length": req.body.length,
          accept: "application/json",
        },
        timeout: 30_000,
      },
      (up) => {
        if ((up.statusCode ?? 500) >= 400) console.warn(`[zoho-forms] the CRM answered ${up.statusCode} (form=${params.get("form") ?? "-"})`);
        res.status(up.statusCode ?? 502);
        res.setHeader("Content-Type", "application/json");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", "no-store");
        up.pipe(res);
      },
    );
    upstream.on("timeout", () => upstream.destroy(new Error("timeout")));
    upstream.on("error", (e) => {
      console.error(`[zoho-forms] could not reach the CRM: ${e.message}`);
      if (!res.headersSent) res.status(503).json({ detail: "The CRM is starting up or unavailable; try again later." });
      else res.end();
    });
    upstream.end(req.body);
  },
);

// Anything else at this address does not exist.
zohoFormsRouter.use((_req, res) => res.status(404).json({ detail: "Not found" }));

// A body that is too large or unreadable is the sender's mistake: answer it here (not the app's generic 500).
zohoFormsRouter.use((err: { status?: number; type?: string }, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(err);
  if (err?.type === "entity.too.large") return res.status(413).json({ detail: "The submission is too large" });
  if (err?.status && err.status >= 400 && err.status < 500) return res.status(400).json({ detail: "The submission could not be read" });
  next(err);
});
