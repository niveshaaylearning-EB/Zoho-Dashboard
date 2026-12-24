import Anthropic from "@anthropic-ai/sdk";
import { Router, type Request } from "express";
import { z } from "zod";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { requireAuth } from "../middleware/auth.js";
import { env } from "../config/env.js";
import { ask, assistantModel, AssistantUnavailable, sectionsCovered } from "../assistant/assistant.js";
import { assistantBudget } from "../assistant/budget.js";
import { logAudit } from "../services/jobService.js";

/**
 * The dashboard assistant (assistant/assistant.ts) for every signed-in person. What it can look up
 * comes from their sections, checked on every question; the question and answer are not stored
 * (the audit log keeps only that a question was asked, how many lookups it took and its cost).
 */
export const assistantRouter = Router();
assistantRouter.use(requireAuth);

// 8 questions a minute and 150 a day per person, one at a time — keeps a stuck tab or a script
// from running up the bill.
const PER_MINUTE = 8;
const PER_DAY = 150;
const asked = new Map<string, number[]>();
const busy = new Set<string>();

function rateLimited(userId: string): string | null {
  const now = Date.now();
  const recent = (asked.get(userId) ?? []).filter((t) => now - t < 24 * 3600_000);
  if (recent.filter((t) => now - t < 60_000).length >= PER_MINUTE) return "Too many questions in a minute — please wait a moment.";
  if (recent.length >= PER_DAY) return "You've reached today's limit of questions. Please try again tomorrow.";
  recent.push(now);
  asked.set(userId, recent);
  return null;
}

const askUser = (req: Request) => ({ id: req.user!.id, email: req.user!.email, name: req.user!.name, isAdmin: req.user!.email === env.ADMIN_EMAIL });

assistantRouter.get(
  "/status",
  asyncHandler(async (req, res) => {
    const user = askUser(req);
    const [sections, budget] = await Promise.all([sectionsCovered(user), assistantBudget()]);
    res.json({
      enabled: Boolean(env.ANTHROPIC_API_KEY),
      sections,
      limitReached: budget.reached,
      // Spend and limit are for the admin only.
      ...(user.isAdmin ? { spentInr: budget.spentInr, capInr: budget.capInr, model: assistantModel() } : {}),
    });
  }),
);

const askBody = z.object({
  question: z.string().trim().min(1, "Type a question").max(2000, "Please keep the question under 2,000 characters"),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(8000) }))
    .max(40)
    .default([]),
});

assistantRouter.post(
  "/ask",
  asyncHandler(async (req, res) => {
    const body = askBody.parse(req.body);
    const user = askUser(req);
    if (busy.has(user.id)) throw new HttpError(429, "I'm still working on your last question.");
    const limited = rateLimited(user.id);
    if (limited) throw new HttpError(429, limited);

    // Earlier turns go back as plain text only (lookups stay inside one question). Must start with a
    // question and alternate.
    const history = body.history.slice(-12);
    while (history.length && history[0]!.role !== "user") history.shift();
    const clean = history.filter((h, i) => h.content.trim() && (i === 0 || h.role !== history[i - 1]!.role));
    if (clean.length && clean[clean.length - 1]!.role === "user") clean.pop();

    busy.add(user.id);
    try {
      const result = await ask(user, body.question, clean);
      await logAudit({
        userId: user.id,
        action: "ASSISTANT_QUESTION",
        entityType: "assistant",
        entityId: "ask",
        details: { lookups: result.steps.length, costInr: Math.round(result.costInr * 100) / 100 },
      }).catch(() => {});
      res.json({ answer: result.answer, steps: result.steps, ...(user.isAdmin ? { costInr: result.costInr } : {}) });
    } catch (err) {
      if (err instanceof AssistantUnavailable) throw new HttpError(400, err.message);
      if (err instanceof Anthropic.RateLimitError) throw new HttpError(429, "The assistant is busy right now — please try again in a minute.");
      if (err instanceof Anthropic.AuthenticationError) {
        console.error("[assistant] Anthropic key rejected");
        throw new HttpError(502, "The assistant can't reach its AI service right now.");
      }
      if (err instanceof Anthropic.APIError) {
        console.error("[assistant] Anthropic error", err.status, err.message);
        throw new HttpError(502, "The assistant's AI service returned an error. Please try again.");
      }
      throw err;
    } finally {
      busy.delete(user.id);
    }
  }),
);
