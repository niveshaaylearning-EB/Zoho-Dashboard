import { Router, type Response } from "express";
import jwt from "jsonwebtoken";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { z } from "zod";
import { and, eq, ne } from "drizzle-orm";
import { db, users, sessions } from "@crm/db";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { requireAuth, sectionsFor, signToken, type AuthUser } from "../middleware/auth.js";
import { isJobsOwner } from "../config/jobsOwner.js";
import { isWhatsappUser } from "../config/whatsappAccess.js";
import { isEmailUser } from "../config/emailAccess.js";
import { env } from "../config/env.js";
import { issueAuthCode, verifyAuthCode } from "../services/authCodeService.js";
import { emailField, phoneField } from "../lib/authFields.js";
import { sendEmail, sendEmailVerifyCode, sendLoginCodeEmail, sendWhatsappCode } from "../integrations/authMessaging.js";

/**
 * Sign-in, modelled on the PF performance dashboard: no passwords — an approved
 * @ALLOWED_EMAIL_DOMAIN user enters their email and gets a 6-digit code by email, and by WhatsApp
 * once their number is verified. Everyone except ADMIN_EMAIL either requests access — full name,
 * then their email confirmed with an email code, then their WhatsApp number confirmed with a
 * WhatsApp code — and waits for the admin's approval, or is added directly by the admin (whose
 * typed-in number isn't trusted until the person confirms it after their first sign-in).
 * One email and one WhatsApp number per person. Sign-in answers the same way whether or not an
 * email has an account, so it can't be used to find out who does.
 */
export const authRouter = Router();

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

const codeField = z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code");

/** Whether another account (a different email) already uses this WhatsApp number. */
export async function phoneTaken(phone: string, exceptEmail: string): Promise<boolean> {
  const [other] = await db.select({ id: users.id }).from(users).where(and(eq(users.whatsappPhone, phone), ne(users.email, exceptEmail))).limit(1);
  return Boolean(other);
}
export const PHONE_TAKEN = "This WhatsApp number is already used by another account — each person needs their own number.";

// Proof (for 30 minutes) that whoever is requesting access confirmed this email with its code.
const signEmailProof = (email: string) => jwt.sign({ email, purpose: "request-access-email" }, env.JWT_SECRET, { expiresIn: "30m" });
function readEmailProof(token: string): string {
  try {
    const p = jwt.verify(token, env.JWT_SECRET) as { email?: string; purpose?: string };
    if (p.purpose === "request-access-email" && p.email) return p.email;
  } catch {
    /* expired or forged: fall through */
  }
  throw new HttpError(400, "Your email confirmation has expired — confirm your email again.");
}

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
// Across all emails from one network address: stops anyone cycling through addresses to send
// codes (each costs a message) or to probe who has an account.
const sendCodeIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ""),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many codes requested from this network — please wait a few minutes and try again." },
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

// Always the same answer, whether or not the email has an account, so this can't be used to
// find out who does. Codes go to the email, and to WhatsApp only once that number is verified.
const LOGIN_CODE_MESSAGE = "If this email has access, a login code is on its way — by email, and on WhatsApp if a confirmed number is on file.";

authRouter.post(
  "/login/request-code",
  sendCodeIpLimiter,
  sendCodeLimiter,
  asyncHandler(async (req, res) => {
    const { email } = z.object({ email: emailField }).parse(req.body);
    await ensureAdminAccount(email);

    const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (user?.status === "PENDING") {
      // Told in their own inbox, never on screen.
      sendEmail(
        email,
        "Your Niveshaay access request is still waiting",
        `Hello ${user.name},\n\nSomeone (hopefully you) tried to sign in with this email. Your access request is still waiting for the admin's approval — you'll get an email once it's approved.\n\n— NIA Tech Team`,
      ).catch((err) => console.error(`[auth] pending notice to ${email} failed:`, err));
    }
    if (user?.status === "APPROVED") {
      const code = await issueAuthCode(email, "LOGIN");
      const viaWhatsapp = Boolean(user.whatsappPhone && user.phoneVerifiedAt);
      const [emailResult, whatsappResult] = await Promise.allSettled([
        sendLoginCodeEmail(email, code),
        viaWhatsapp ? sendWhatsappCode(user.whatsappPhone!, code) : Promise.resolve(),
      ]);
      if (emailResult.status === "rejected") console.error(`[auth] login code email to ${email} failed:`, emailResult.reason);
      if (whatsappResult.status === "rejected") console.error(`[auth] login code WhatsApp to ${email} failed:`, whatsappResult.reason);
      if (emailResult.status === "rejected" && (!viaWhatsapp || whatsappResult.status === "rejected")) {
        // Never shown on screen — only in the server log, so whoever runs the server can still get
        // the admin in if every channel is down.
        console.error(`[auth] could not deliver login code for ${email} by any channel. Code: ${code}`);
      }
    }
    res.json({ message: LOGIN_CODE_MESSAGE });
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

// Step 1: an email → a code to that inbox (proves they own it). An email that already has access
// gets a "just sign in" note instead — the screen answers the same either way.
authRouter.post(
  "/request-access/send-email-code",
  sendCodeIpLimiter,
  sendCodeLimiter,
  asyncHandler(async (req, res) => {
    const { email } = z.object({ email: emailField }).parse(req.body);
    const [existing] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (existing?.status === "APPROVED" || email === env.ADMIN_EMAIL) {
      sendEmail(
        email,
        "You already have Niveshaay access",
        `Hello,\n\nSomeone (hopefully you) asked for access with this email, but it already has access. Just sign in:\n${env.WEB_ORIGIN}/login\n\n— NIA Tech Team`,
      ).catch((err) => console.error(`[auth] already-has-access note to ${email} failed:`, err));
    } else {
      const code = await issueAuthCode(email, "EMAIL_VERIFY");
      try {
        await sendEmailVerifyCode(email, code);
      } catch (err) {
        console.error(`[auth] email verify code to ${email} failed:`, err);
        throw new HttpError(502, "Couldn't send the email code right now — please try again in a minute.");
      }
    }
    res.json({ message: "We've emailed a 6-digit code to that address." });
  }),
);

// Step 2: the email code → a short-lived proof that the email is theirs, for the next steps.
authRouter.post(
  "/request-access/verify-email",
  verifyLimiter,
  asyncHandler(async (req, res) => {
    const { email, code } = z.object({ email: emailField, code: codeField }).parse(req.body);
    if (!(await verifyAuthCode(email, "EMAIL_VERIFY", code))) {
      throw new HttpError(400, "The email code is wrong or has expired — send a new one.");
    }
    res.json({ emailProof: signEmailProof(email) });
  }),
);

// Step 3: WhatsApp number → a code on WhatsApp. Only once the email is confirmed.
authRouter.post(
  "/request-access/send-phone-code",
  sendCodeIpLimiter,
  sendCodeLimiter,
  asyncHandler(async (req, res) => {
    const { emailProof, phone } = z.object({ emailProof: z.string().min(10), phone: phoneField }).parse(req.body);
    const email = readEmailProof(emailProof);
    if (await phoneTaken(phone, email)) throw new HttpError(409, PHONE_TAKEN);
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

// Step 4: the WhatsApp code → the request goes to the admin for approval.
authRouter.post(
  "/request-access",
  verifyLimiter,
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        name: z.string().trim().min(2, "Enter your full name").max(120),
        emailProof: z.string().min(10),
        phone: phoneField,
        phoneCode: codeField,
      })
      .parse(req.body);
    const email = readEmailProof(input.emailProof);

    const [existing] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (existing?.status === "APPROVED") throw new HttpError(409, "This email already has access — just sign in.");
    if (await phoneTaken(input.phone, email)) throw new HttpError(409, PHONE_TAKEN);
    if (!(await verifyAuthCode(email, "PHONE_VERIFY", input.phoneCode, input.phone))) {
      throw new HttpError(400, "The WhatsApp code is wrong or has expired — send a new one.");
    }

    const values = { name: input.name, whatsappPhone: input.phone, phoneVerifiedAt: new Date(), status: "PENDING" };
    if (existing) {
      // A rejected or still-pending request can be re-submitted; it goes back to waiting.
      await db.update(users).set(values).where(eq(users.id, existing.id));
    } else {
      await db.insert(users).values({ email, role: "VIEWER", ...values });
    }

    sendEmail(
      env.ADMIN_EMAIL,
      `Access request: ${input.name}`,
      `${input.name} (${email}, WhatsApp ${input.phone} — email and WhatsApp both confirmed) has requested access to the ` +
        `Niveshaay dashboard.\n\nApprove or reject it under "Access requests" after signing in:\n${env.WEB_ORIGIN}/access-requests`,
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
    const owner = await isJobsOwner(req.user!);
    res.json({
      user: {
        ...req.user,
        name: user?.name ?? req.user!.name,
        whatsappPhone: user?.whatsappPhone ?? null,
        phoneVerified: Boolean(user?.whatsappPhone && user?.phoneVerifiedAt),
        // Only ADMIN_EMAIL is the admin — the ADMIN role alone doesn't grant it (nobody else can
        // be given that role, and this keeps one source of truth).
        isAdmin: req.user!.email === env.ADMIN_EMAIL,
        // For showing the right home-page cards only — every section's API checks it again itself.
        sections: await sectionsFor(req.user!),
        // The Jobs card: only for JOBS_OWNER_EMAIL (config/jobsOwner.ts); /jobs-app checks it again.
        jobs: owner,
        // The newer (animated) version of the dashboard is a preview for that same one person only.
        newVersion: owner,
        // The WhatsApp card: only for the two people in config/whatsappAccess.ts; /api/whatsapp checks it again.
        whatsapp: await isWhatsappUser(req.user!),
        // The Email card: the same two people (config/emailAccess.ts); /api/email checks it again.
        emailInbox: await isEmailUser(req.user!),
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
    if (await phoneTaken(phone, req.user!.email)) throw new HttpError(409, PHONE_TAKEN);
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
    if (await phoneTaken(phone, req.user!.email)) throw new HttpError(409, PHONE_TAKEN);
    await db.update(users).set({ whatsappPhone: phone, phoneVerifiedAt: new Date() }).where(eq(users.id, req.user!.id));
    res.json({ whatsappPhone: phone });
  }),
);
