import crypto from "node:crypto";
import http from "node:http";
import express, { Router, type NextFunction, type Request, type Response } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { env } from "../config/env.js";

/**
 * The AIF link's public door: the Niveshaay AIF team's CRM (a separate app) hands leads to our CRM
 * section here, with one shared secret (the X-Partner-Key header). Nothing else is reachable through it.
 *
 *   POST /api/partner/leads   a lead (JSON, at most 64 KB) -> the CRM engine's /api/partner/leads
 *   GET  /api/partner/ping    the AIF side checking the link
 *
 * No dashboard sign-in (the AIF CRM has none of ours), so it is locked down instead: the key is checked
 * here in constant time before anything reaches the engine (and again by the engine), wrong keys are
 * rate-limited per address, bodies are capped, and only these two exact paths exist. The key is the
 * CRM engine's own setting (CRM_ENV_PARTNER_API_KEY); with no key of 32+ characters the door is shut.
 */
export const partnerRouter = Router();

const MIN_KEY = 32;

function partnerKey(): string {
  return (process.env.CRM_ENV_PARTNER_API_KEY ?? "").trim();
}

function keyMatches(supplied: unknown): boolean {
  const key = partnerKey();
  if (key.length < MIN_KEY || typeof supplied !== "string") return false;
  // Hash both sides first so the comparison takes the same time whatever the lengths.
  const a = crypto.createHash("sha256").update(key).digest();
  const b = crypto.createHash("sha256").update(supplied.trim()).digest();
  return crypto.timingSafeEqual(a, b);
}

// Generous for real use (a transfer is one request; the AIF side retries every 5 minutes), tight for anyone guessing.
const allLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 300,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ""),
  standardHeaders: true,
  legacyHeaders: false,
  message: { detail: "Too many requests" },
});
const badKeyLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ""),
  standardHeaders: true,
  legacyHeaders: false,
  message: { detail: "Too many requests" },
});

function requireKey(req: Request, res: Response, next: NextFunction) {
  if (partnerKey().length < MIN_KEY) return res.status(503).json({ detail: "The AIF link is not set up here yet." });
  if (!keyMatches(req.headers["x-partner-key"])) return res.status(401).json({ detail: "Invalid partner key" });
  next();
}

function forward(req: Request, res: Response, method: "GET" | "POST", enginePath: string, body?: Buffer) {
  const headers: Record<string, string | number> = {
    "X-Internal-Secret": env.CRM_SECRET,
    "X-Partner-Key": String(req.headers["x-partner-key"] ?? ""),
    accept: "application/json",
  };
  if (body) {
    headers["content-type"] = "application/json";
    headers["content-length"] = body.length;
  }
  const upstream = http.request(
    { host: "127.0.0.1", port: env.CRM_API_PORT, method, path: enginePath, headers, timeout: 30_000 },
    (up) => {
      res.status(up.statusCode ?? 502);
      res.setHeader("Content-Type", "application/json");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "no-store");
      up.pipe(res);
    },
  );
  upstream.on("timeout", () => upstream.destroy(new Error("timeout")));
  upstream.on("error", () => {
    if (!res.headersSent) res.status(503).json({ detail: "The CRM is starting up or unavailable; try again later." });
    else res.end();
  });
  upstream.end(body);
}

partnerRouter.use(allLimiter, badKeyLimiter);

partnerRouter.get("/ping", requireKey, (req, res) => forward(req, res, "GET", "/api/partner/ping"));

partnerRouter.post(
  "/leads",
  requireKey,
  express.raw({ type: "application/json", limit: "64kb" }),
  (req: Request, res: Response) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ detail: "Send the lead as JSON" });
    forward(req, res, "POST", "/api/partner/leads", req.body);
  },
);

// Every other address under /api/partner does not exist.
partnerRouter.use((_req, res) => res.status(404).json({ detail: "Not found" }));

// A body that is too large or unreadable is the sender's mistake: answer it here (not the app's generic 500).
partnerRouter.use((err: { status?: number; type?: string }, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(err);
  if (err?.type === "entity.too.large") return res.status(413).json({ detail: "The lead is too large" });
  if (err?.status && err.status >= 400 && err.status < 500) return res.status(400).json({ detail: "The lead could not be read" });
  next(err);
});
