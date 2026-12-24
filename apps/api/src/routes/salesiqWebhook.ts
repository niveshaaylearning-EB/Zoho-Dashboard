import crypto from "node:crypto";
import express, { Router, type NextFunction, type Request, type Response } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { eq } from "drizzle-orm";
import { db, waEvents } from "@crm/db";
import { env } from "../config/env.js";
import { refreshConversation } from "../whatsapp/sync.js";

/**
 * SalesIQ's conversation webhooks, for instant updates in the WhatsApp section:
 *
 *   POST /api/webhooks/salesiq?key=<SALESIQ_WEBHOOK_KEY>      (JSON, at most 512 KB)
 *   events: conversation.created / .visitor.replied / .operator.replied / .missed / .completed /
 *           .attender.updated (any other conversation event is handled the same way)
 *
 * No dashboard sign-in (SalesIQ's servers have none), so it is locked down instead:
 *   - the key in the URL (32+ characters, compared in constant time) is required; with no key set
 *     the webhook answers 503 and does nothing;
 *   - optionally SalesIQ's signature (x-siqsignature, RSA-SHA256, checked against the public key(s)
 *     from SalesIQ's webhook settings in SALESIQ_WEBHOOK_PUBLIC_KEY);
 *   - wrong keys are rate-limited per address; the same delivery twice is ignored (body hash);
 *   - and above all, the call's content is never stored as a message: it only says WHICH chat
 *     changed, and that chat is then read from the SalesIQ API itself. A forged call can at most
 *     make us re-read a chat that is already ours.
 */
export const salesiqWebhookRouter = Router();

const MIN_KEY = 32;
const key = () => env.SALESIQ_WEBHOOK_KEY.trim();

function keyMatches(supplied: string): boolean {
  const k = key();
  if (k.length < MIN_KEY || !supplied) return false;
  const a = crypto.createHash("sha256").update(k).digest();
  const b = crypto.createHash("sha256").update(supplied).digest();
  return crypto.timingSafeEqual(a, b);
}

function publicKeys(): string[] {
  return env.SALESIQ_WEBHOOK_PUBLIC_KEY.split("||")
    .map((k) => k.replace(/\\n/g, "\n").trim())
    .filter(Boolean)
    .map((k) => (k.includes("BEGIN") ? k : `-----BEGIN PUBLIC KEY-----\n${k}\n-----END PUBLIC KEY-----`));
}

function signatureOk(raw: Buffer, signature: string): boolean {
  const keys = publicKeys();
  if (!keys.length) return true; // not switched on
  if (!signature) return false;
  return keys.some((k) => {
    try {
      return crypto.verify("RSA-SHA256", raw, k, Buffer.from(signature, "base64"));
    } catch {
      return false;
    }
  });
}

const allLimiter = rateLimit({
  windowMs: 10 * 60_000,
  limit: 3000,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ""),
  standardHeaders: true,
  legacyHeaders: false,
  message: { detail: "Too many requests" },
});
const badKeyLimiter = rateLimit({
  windowMs: 60 * 60_000,
  limit: 30,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.statusCode !== 401,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ""),
  standardHeaders: true,
  legacyHeaders: false,
  message: { detail: "Too many requests" },
});

function requireKey(req: Request, res: Response, next: NextFunction) {
  if (key().length < MIN_KEY) return res.status(503).json({ detail: "The webhook is not set up yet." });
  const supplied = typeof req.query.key === "string" ? req.query.key : String(req.headers["x-webhook-secret"] ?? "");
  if (!keyMatches(supplied.trim())) {
    console.warn(`[salesiq-webhook] refused: wrong or missing key (from ${req.ip ?? "?"})`);
    return res.status(401).json({ detail: "Invalid key" });
  }
  next();
}

/** The conversation id in a SalesIQ event, wherever this event type keeps it. */
export function conversationIdOf(body: unknown): string | null {
  const ok = (v: unknown) => (typeof v === "string" || typeof v === "number") && /^\d{6,30}$/.test(String(v)) ? String(v) : null;
  const b = (body ?? {}) as Record<string, any>;
  const direct =
    ok(b.conversation_id) ??
    ok(b.data?.conversation_id) ??
    ok(b.data?.conversation?.id) ??
    ok(b.conversation?.id) ??
    ok(b.entity_id) ??
    ok(b.data?.chat_id) ??
    ok(b.data?.id);
  if (direct) return direct;
  // Last resort: the first "conversation_id" anywhere in the event.
  const stack: unknown[] = [b];
  for (let n = 0; stack.length && n < 500; n++) {
    const cur = stack.pop();
    if (!cur || typeof cur !== "object") continue;
    for (const [k, v] of Object.entries(cur as object)) {
      if (k === "conversation_id" && ok(v)) return ok(v);
      if (v && typeof v === "object") stack.push(v);
    }
  }
  return null;
}

salesiqWebhookRouter.post(
  "/",
  allLimiter,
  badKeyLimiter,
  requireKey,
  express.raw({ type: () => true, limit: "512kb" }),
  async (req: Request, res: Response) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from("");
    if (!signatureOk(raw, String(req.headers["x-siqsignature"] ?? ""))) {
      console.warn(`[salesiq-webhook] refused: bad signature (from ${req.ip ?? "?"})`);
      return res.status(401).json({ detail: "Invalid signature" });
    }
    let body: Record<string, unknown> = {};
    try {
      body = raw.length ? JSON.parse(raw.toString("utf8")) : {};
    } catch {
      return res.status(400).json({ detail: "Not JSON" });
    }
    const event = String(body.event ?? body.event_type ?? body.type ?? "").slice(0, 80) || null;
    const conversationId = conversationIdOf(body);
    const bodyHash = crypto.createHash("sha256").update(raw).digest("hex");
    let eventId: string | undefined;
    try {
      const [row] = await db
        .insert(waEvents)
        .values({ bodyHash, event, conversationId })
        .onConflictDoNothing({ target: waEvents.bodyHash })
        .returning({ id: waEvents.id });
      eventId = row?.id;
    } catch (err) {
      console.error("[salesiq-webhook] couldn't record the call:", err instanceof Error ? err.message : err);
      // Answer an error so SalesIQ tries again later; nothing was done.
      return res.status(500).json({ detail: "Try again" });
    }
    // Answer at once (SalesIQ waits only briefly); the chat is read from SalesIQ afterwards.
    res.json({ ok: true, duplicate: !eventId });
    if (!eventId || !conversationId) return;
    refreshConversation(conversationId)
      .then(() => db.update(waEvents).set({ processedAt: new Date() }).where(eq(waEvents.id, eventId!)))
      .catch((err) =>
        db
          .update(waEvents)
          .set({ processedAt: new Date(), error: String(err instanceof Error ? err.message : err).slice(0, 500) })
          .where(eq(waEvents.id, eventId!))
          .catch(() => undefined),
      );
  },
);
