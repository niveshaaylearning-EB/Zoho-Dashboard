import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import rateLimit from "express-rate-limit";
import { eq } from "drizzle-orm";
import { db, users, sessions } from "@crm/db";
import { loginSchema, changePasswordSchema } from "@crm/shared";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { requireAuth, signToken, type AuthUser } from "../middleware/auth.js";
import { env } from "../config/env.js";

export const authRouter = Router();

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

// No lockout/backoff on login before this — an attacker could brute-force a password with no
// delay at all. 10 attempts per 15 minutes per IP; deliberately loose enough that a real user
// mistyping their password a few times never notices it.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many login attempts — please wait a few minutes and try again." },
});

authRouter.post(
  "/login",
  loginLimiter,
  asyncHandler(async (req, res) => {
    const input = loginSchema.parse(req.body);
    const [user] = await db.select().from(users).where(eq(users.email, input.email)).limit(1);
    if (!user || !(await bcrypt.compare(input.password, user.passwordHash))) {
      throw new HttpError(401, "Invalid email or password");
    }

    const [session] = await db
      .insert(sessions)
      .values({ userId: user.id, expiresAt: new Date(Date.now() + SESSION_TTL_MS) })
      .returning();

    const authUser: AuthUser = { id: user.id, email: user.email, name: user.name, role: user.role, sessionId: session.id };
    const token = signToken(authUser);
    res.cookie("token", token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: SESSION_TTL_MS,
    });
    res.json({ user: authUser });
  }),
);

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

authRouter.get("/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});

authRouter.patch(
  "/me/password",
  requireAuth,
  asyncHandler(async (req, res) => {
    const input = changePasswordSchema.parse(req.body);
    const [user] = await db.select().from(users).where(eq(users.id, req.user!.id)).limit(1);
    if (!user || !(await bcrypt.compare(input.currentPassword, user.passwordHash))) {
      throw new HttpError(403, "Current password is incorrect");
    }
    const passwordHash = await bcrypt.hash(input.newPassword, 10);
    await db.update(users).set({ passwordHash }).where(eq(users.id, user.id));
    res.json({ ok: true });
  }),
);
