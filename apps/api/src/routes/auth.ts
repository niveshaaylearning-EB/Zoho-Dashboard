import { Router, type Response } from "express";
import jwt from "jsonwebtoken";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, users, sessions } from "@crm/db";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { requireAuth, sectionsFor, signToken, type AuthUser } from "../middleware/auth.js";
import { env } from "../config/env.js";
import { issueAuthCode, verifyAuthCode } from "../services/authCodeService.js";
import { sendEmail, sendLoginCodeEmail, sendWhatsappCode } from "../integrations/authMessaging.js";

/**
 * Sign-in, modelled on the PF performance dashboard: no passwords — an approved
 * @ALLOWED_EMAIL_DOMAIN user enters their email and gets a 6-digit code by email AND WhatsApp.
 * Everyone except ADMIN_EMAIL first requests access (name + email + a WhatsApp number verified
 * with a WhatsApp code) and can only sign in once the admin approves it. Name and WhatsApp number
 * are saved with the request and never asked for again; a user with no number on file (accounts
 * from before this) adds one once, from their profile, right after signing in.
 */
export const authRouter = Router();

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

const emailField = z
  .string()
  .trim()
  .toLowerCase()
  .email("Enter a valid email address")
  .refine((e) => e.endsWith(`@${env.ALLOWED_EMAIL_DOMAIN}`), `Only @${env.ALLOWED_EMAIL_DOMAIN} email addresses can sign in`);

// Accepts "+919876543210", "919876543210" or a bare 10-digit Indian number ("98765 43210").
const phoneField = z
  .string()
  .transform((raw) => {
    const digits = raw.replace(/[^\d+]/g, "");
    if (/^\d{10}$/.test(digits)) return `+91${digits}`;
    if (/^91\d{10}$/.test(digits)) return `+${digits}`;
    return digits;
  })
  .refine((p) => /^\+\d{8,15}$/.test(p), "Enter a valid WhatsApp number, e.g. 98765 43210 or +919876543210");

const codeField = z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code");

// Sending a code costs real email/WhatsApp messages, so it's capped per IP + email; checking one
// is capped separately (each code also allows only 5 wrong guesses — see authCodeService).
const sendCodeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip ?? "")}|${String(req.body?.email ?? "").trim().toLowerCase()}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many codes requested — please wait a few minutes and try again." },
});
const verifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip ?? "")}|${String(req.body?.email ?? "").trim().toLowerCase()}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many attempts — please wait a few minutes and try again." },
});

/** The admin always exists, is approved and is an ADMIN — created on their first sign-in. */
async function ensureAdminAccount(email: string) {
  if (email !== env.ADMIN_EMAIL) return;
  const [existing] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (!existing) {
    await db.insert(users).values({ email, name: "Jay Chaudhari", role: "ADMIN", status: "APPROVED" });
  } else if (existing.role !== "ADMIN" || existing.status !== "APPROVED") {
    await db.update(users).set({ role: "ADMIN", status: "APPROVED" }).where(eq(users.id, existing.id));
  }
}

async function startSession(res: Response, user: typeof users.$inferSelect): Promise<AuthUser> {
  const [session] = await db
    .insert(sessions)
    .values({ userId: user.id, expiresAt: new Date(Date.now() + SESSION_TTL_MS) })
    .returning();
  const authUser: AuthUser = { id: user.id, email: user.email, name: user.name, role: user.role, sessionId: session.id };
  res.cookie("token", signToken(authUser), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: SESSION_TTL_MS,
  });
  return authUser;
}

function maskPhone(phone: string): string {
  return `${phone.slice(0, 3)}••••••${phone.slice(-4)}`;
}

// ── Sign in ───────────────────────────────────────────────────────────────────

authRouter.post(
  "/login/request-code",
  sendCodeLimiter,
  asyncHandler(async (req, res) => {
    const { email } = z.object({ email: emailField }).parse(req.body);
    await ensureAdminAccount(email);

    const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (!user) throw new HttpError(404, "No account with this email yet — request access first.");
    if (user.status === "PENDING") throw new HttpError(403, "Your access request is waiting for approval. You'll get an email once it's approved.");
    if (user.status !== "APPROVED") throw new HttpError(403, "Access for this email hasn't been approved. Contact the admin.");

    const code = await issueAuthCode(email, "LOGIN");
    const sent: string[] = [];
    const [emailResult, whatsappResult] = await Promise.allSettled([
      sendLoginCodeEmail(email, code),
      user.whatsappPhone ? sendWhatsappCode(user.whatsappPhone, code) : Promise.reject(new Error("no number on file")),
    ]);
    if (emailResult.status === "fulfilled") sent.push("email");
    else console.error(`[auth] login code email to ${email} failed:`, emailResult.reason);
    if (whatsappResult.status === "fulfilled") sent.push(`WhatsApp (${maskPhone(user.whatsappPhone!)})`);
    else if (user.whatsappPhone) console.error(`[auth] login code WhatsApp to ${email} failed:`, whatsappResult.reason);

    if (sent.length === 0) {
      // Never shown on screen (that would let anyone sign in as anyone) — only in the server log,
      // so whoever runs the server can still get the admin in if both channels are down.
      console.error(`[auth] could not deliver login code for ${email} by any channel. Code: ${code}`);
      throw new HttpError(502, "Couldn't send your login code right now — please try again in a minute.");
    }
    res.json({ sentVia: sent });
  }),
);

authRouter.post(
  "/login/verify",
  verifyLimiter,
  asyncHandler(async (req, res) => {
    const { email, code } = z.object({ email: emailField, code: codeField }).parse(req.body);
    const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (!user || user.status !== "APPROVED" || !(await verifyAuthCode(email, "LOGIN", code))) {
      throw new HttpError(401, "That code is wrong or has expired — check it, or request a new one.");
    }
    const authUser = await startSession(res, user);
    res.json({ user: { ...authUser, whatsappPhone: user.whatsappPhone } });
  }),
);

// ── Request access ────────────────────────────────────────────────────────────

authRouter.post(
  "/request-access/send-phone-code",
  sendCodeLimiter,
  asyncHandler(async (req, res) => {
    const { email, phone } = z.object({ email: emailField, phone: phoneField }).parse(req.body);
    const [existing] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (existing?.status === "APPROVED") throw new HttpError(409, "This email already has access — just sign in.");
    const code = await issueAuthCode(email, "PHONE_VERIFY", phone);
    try {
      await sendWhatsappCode(phone, code);
    } catch (err) {
      console.error(`[auth] WhatsApp verify code to ${phone} failed:`, err);
      throw new HttpError(502, "Couldn't send a WhatsApp code to that number — check it and try again.");
    }
    res.json({ sentTo: maskPhone(phone) });
  }),
);

authRouter.post(
  "/request-access",
  verifyLimiter,
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        name: z.string().trim().min(2, "Enter your full name"),
        email: emailField,
        phone: phoneField,
        phoneCode: codeField,
      })
      .parse(req.body);

    const [existing] = await db.select().from(users).where(eq(users.email, input.email)).limit(1);
    if (existing?.status === "APPROVED") throw new HttpError(409, "This email already has access — just sign in.");
    if (!(await verifyAuthCode(input.email, "PHONE_VERIFY", input.phoneCode, input.phone))) {
      throw new HttpError(400, "The WhatsApp code is wrong or has expired — send a new one.");
    }

    if (existing) {
      // A rejected or still-pending request can be re-submitted; it goes back to waiting.
      await db
        .update(users)
        .set({ name: input.name, whatsappPhone: input.phone, status: "PENDING" })
        .where(eq(users.id, existing.id));
    } else {
      await db.insert(users).values({
        email: input.email,
        name: input.name,
        whatsappPhone: input.phone,
        role: "VIEWER",
        status: "PENDING",
      });
    }

    sendEmail(
      env.ADMIN_EMAIL,
      `Access request: ${input.name}`,
      `${input.name} (${input.email}, WhatsApp ${input.phone}) has requested access to the Niveshaay ` +
        `Communication Control Center.\n\nApprove or reject it under "Access requests" after signing in:\n${env.WEB_ORIGIN}/access-requests`,
    ).catch((err) => console.error("[auth] admin notification email failed:", err));

    res.json({ ok: true });
  }),
);

// ── Session ───────────────────────────────────────────────────────────────────

authRouter.post(
  "/logout",
  asyncHandler(async (req, res) => {
    // Best-effort: revoke the session server-side too, not just clear the cookie client-side —
    // otherwise a token captured before logout stays valid for its full remaining lifetime.
    // Always succeeds even if the token is missing/already invalid, so logout is never stuck.
    const token = req.cookies?.token;
    if (token) {
      try {
        const payload = jwt.verify(token, env.JWT_SECRET) as AuthUser;
        if (payload.sessionId) {
          await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, payload.sessionId));
        }
      } catch {
        // Token already invalid/expired — nothing to revoke.
      }
    }
    res.clearCookie("token");
    res.json({ ok: true });
  }),
);

// Profile fields (WhatsApp number, status) come from the database, not the token, so a change is
// visible immediately without signing in again.
authRouter.get(
  "/me",
  requireAuth,
  asyncHandler(async (req, res) => {
    const [user] = await db.select().from(users).where(eq(users.id, req.user!.id)).limit(1);
    res.json({
      user: {
        ...req.user,
        name: user?.name ?? req.user!.name,
        whatsappPhone: user?.whatsappPhone ?? null,
        // Only ADMIN_EMAIL is the admin — the ADMIN role alone doesn't grant it (nobody else can
        // be given that role, and this keeps one source of truth).
        isAdmin: req.user!.email === env.ADMIN_EMAIL,
        // For showing the right home-page cards only — every section's API checks it again itself.
        sections: await sectionsFor(req.user!),
      },
    });
  }),
);

authRouter.patch(
  "/me",
  requireAuth,
  asyncHandler(async (req, res) => {
    const { name } = z.object({ name: z.string().trim().min(2, "Enter your full name") }).parse(req.body);
    await db.update(users).set({ name }).where(eq(users.id, req.user!.id));
    res.json({ ok: true });
  }),
);

authRouter.post(
  "/me/phone/send-code",
  requireAuth,
  sendCodeLimiter,
  asyncHandler(async (req, res) => {
    const { phone } = z.object({ phone: phoneField }).parse(req.body);
    const code = await issueAuthCode(req.user!.email, "PHONE_VERIFY", phone);
    try {
      await sendWhatsappCode(phone, code);
    } catch (err) {
      console.error(`[auth] WhatsApp verify code to ${phone} failed:`, err);
      throw new HttpError(502, "Couldn't send a WhatsApp code to that number — check it and try again.");
    }
    res.json({ sentTo: maskPhone(phone) });
  }),
);

authRouter.post(
  "/me/phone",
  requireAuth,
  verifyLimiter,
  asyncHandler(async (req, res) => {
    const { phone, code } = z.object({ phone: phoneField, code: codeField }).parse(req.body);
    if (!(await verifyAuthCode(req.user!.email, "PHONE_VERIFY", code, phone))) {
      throw new HttpError(400, "That code is wrong or has expired — send a new one.");
    }
    await db.update(users).set({ whatsappPhone: phone }).where(eq(users.id, req.user!.id));
    res.json({ whatsappPhone: phone });
  }),
);
