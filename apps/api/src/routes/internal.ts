import crypto from "node:crypto";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { env } from "../config/env.js";
import { claudeAllowed, recordClaudeUsage } from "../services/aiBudget.js";

/**
 * Machine-to-machine endpoints for the section engines running behind this app (the Email tracker
 * today): they check and report against the shared monthly AI budget here. Never for browsers —
 * a request must come from this same machine AND carry INTERNAL_SECRET, compared in constant time.
 */
export const internalRouter = Router();

function isLoopback(ip: string | undefined): boolean {
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

internalRouter.use((req: Request, res: Response, next: NextFunction) => {
  const given = Buffer.from(String(req.headers["x-internal-secret"] ?? ""));
  const expected = Buffer.from(env.INTERNAL_SECRET);
  const secretOk = expected.length > 0 && given.length === expected.length && crypto.timingSafeEqual(given, expected);
  if (!secretOk || !isLoopback(req.socket.remoteAddress)) return res.status(404).json({ error: "Not found" });
  next();
});

internalRouter.get(
  "/ai-budget",
  asyncHandler(async (_req, res) => {
    res.json({ claudeAllowed: await claudeAllowed() });
  }),
);

internalRouter.post(
  "/ai-budget/usage",
  asyncHandler(async (req, res) => {
    const u = z
      .object({
        feature: z.string().min(1).max(60),
        model: z.string().min(1).max(60),
        inputTokens: z.number().int().min(0),
        outputTokens: z.number().int().min(0),
      })
      .parse(req.body);
    await recordClaudeUsage(u.feature, u.model, u.inputTokens, u.outputTokens);
    res.json({ ok: true });
  }),
);
