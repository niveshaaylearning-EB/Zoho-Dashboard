import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { isNull, eq, gt, and } from "drizzle-orm";
import { db, sessions, users } from "@crm/db";
import { env } from "../config/env.js";
import { roleHasPermission, type Permission, type SectionKey, type UserRole } from "@crm/shared";
import { asyncHandler } from "../lib/asyncHandler.js";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  sessionId: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function signToken(user: AuthUser): string {
  return jwt.sign(user, env.JWT_SECRET, { expiresIn: "12h" });
}

/**
 * Verifies the JWT signature/expiry AND that its session hasn't been revoked (logout) or expired
 * server-side — a valid-looking token alone isn't enough, since a captured token would otherwise
 * stay usable for its full 12h life regardless of logout. See sessions table in schema.ts.
 */
export const requireAuth = asyncHandler(async function requireAuth(req: Request, res: Response, next: NextFunction) {
  // Already verified earlier in this request (e.g. by requireSection's mount) — don't re-query.
  if (req.user) return next();
  const token = req.cookies?.token ?? req.headers.authorization?.replace(/^Bearer\s+/i, "");
  if (!token) {
    return res.status(401).json({ error: "Not authenticated" });
  }
  let payload: AuthUser;
  try {
    payload = jwt.verify(token, env.JWT_SECRET) as AuthUser;
  } catch {
    return res.status(401).json({ error: "Invalid or expired session" });
  }
  if (!payload.sessionId) {
    // Token was issued before session revocation existed — treat as invalid so it's replaced by
    // a fresh, revocable one on next login, rather than silently trusting an unrevocable token.
    return res.status(401).json({ error: "Invalid or expired session" });
  }
  const [session] = await db
    .select()
    .from(sessions)
    .where(and(eq(sessions.id, payload.sessionId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())))
    .limit(1);
  if (!session) {
    return res.status(401).json({ error: "Invalid or expired session" });
  }
  req.user = payload;
  next();
});

export function requirePermission(permission: Permission) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: "Not authenticated" });
    }
    if (!roleHasPermission(req.user.role, permission)) {
      return res.status(403).json({ error: `Role ${req.user.role} lacks '${permission}' permission` });
    }
    next();
  };
}

/** The sections a user may open: every section for the admin, otherwise their users.sections. */
export async function sectionsFor(user: { id: string; email: string }): Promise<string[]> {
  if (user.email === env.ADMIN_EMAIL) return ["COMMUNICATION", "EMAIL_TRACKER", "DISTRIBUTOR"];
  const [row] = await db.select({ sections: users.sections }).from(users).where(eq(users.id, user.id)).limit(1);
  return row?.sections ?? [];
}

/**
 * Blocks every route of a home-page section the signed-in user hasn't been given. Read from the
 * database on each request (not the session token), so a change on Access requests applies
 * immediately. Mount after requireAuth.
 */
export function requireSection(section: SectionKey) {
  return asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    if (!(await sectionsFor(req.user)).includes(section)) {
      return res.status(403).json({ error: "You don't have access to this section. Ask the admin to add it on Access requests." });
    }
    next();
  });
}
