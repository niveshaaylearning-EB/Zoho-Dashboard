import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db, users, sessions } from "@crm/db";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { requireAuth } from "../middleware/auth.js";
import { env } from "../config/env.js";
import { SECTION_KEYS } from "@crm/shared";
import { sendEmail } from "../integrations/authMessaging.js";

/**
 * The admin's (ADMIN_EMAIL — and only them) view of who can sign in: approve or reject access
 * requests, change someone's role, or remove their access. Roles given here never include ADMIN,
 * so the admin stays the only person who can let anyone else in.
 */
export const accessRequestsRouter = Router();
accessRequestsRouter.use(requireAuth);
accessRequestsRouter.use((req: Request, _res: Response, next: NextFunction) => {
  if (req.user?.email !== env.ADMIN_EMAIL) throw new HttpError(403, "Only the admin can manage access");
  next();
});

const ASSIGNABLE_ROLES = ["CREATOR", "APPROVER", "VIEWER"] as const;
// Only known section keys can ever be stored; at least one, de-duplicated.
const sectionsField = z
  .array(z.enum(SECTION_KEYS as [string, ...string[]]))
  .min(1, "Give access to at least one section")
  .transform((list) => [...new Set(list)]);

async function getUserOr404(id: string) {
  const [user] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  if (!user) throw new HttpError(404, "User not found");
  if (user.email === env.ADMIN_EMAIL) throw new HttpError(400, "The admin account can't be changed here");
  return user;
}

// Role lives in the session token, so any change to someone's access signs them out everywhere —
// their next sign-in picks up the new role (or is refused).
async function signOutEverywhere(userId: string) {
  await db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
}

accessRequestsRouter.get(
  "/",
  asyncHandler(async (_req, res) => {
    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
        status: users.status,
        whatsappPhone: users.whatsappPhone,
        sections: users.sections,
        createdAt: users.createdAt,
        approvedAt: users.approvedAt,
      })
      .from(users)
      .orderBy(desc(users.createdAt));
    res.json({ users: rows, adminEmail: env.ADMIN_EMAIL });
  }),
);

accessRequestsRouter.post(
  "/:id/approve",
  asyncHandler(async (req, res) => {
    const { role, sections } = z.object({ role: z.enum(ASSIGNABLE_ROLES), sections: sectionsField }).parse(req.body);
    const user = await getUserOr404(req.params.id);
    await db
      .update(users)
      .set({ status: "APPROVED", role, sections, approvedBy: req.user!.id, approvedAt: new Date() })
      .where(eq(users.id, user.id));
    sendEmail(
      user.email,
      "Your Niveshaay access is approved",
      `Hello ${user.name},\n\nYour access to the Niveshaay Communication Control Center has been approved.\n\n` +
        `Sign in with your email — you'll get a login code by email and WhatsApp:\n${env.WEB_ORIGIN}/login\n\n— NIA Tech Team`,
    ).catch((err) => console.error("[access] approval email failed:", err));
    res.json({ ok: true });
  }),
);

accessRequestsRouter.post(
  "/:id/role",
  asyncHandler(async (req, res) => {
    const { role } = z.object({ role: z.enum(ASSIGNABLE_ROLES) }).parse(req.body);
    const user = await getUserOr404(req.params.id);
    await db.update(users).set({ role }).where(eq(users.id, user.id));
    await signOutEverywhere(user.id);
    res.json({ ok: true });
  }),
);

// Changes which home-page sections someone can open. Takes effect on their very next request
// (requireSection reads it from the database), so no sign-out is needed.
accessRequestsRouter.post(
  "/:id/sections",
  asyncHandler(async (req, res) => {
    const { sections } = z.object({ sections: sectionsField }).parse(req.body);
    const user = await getUserOr404(req.params.id);
    await db.update(users).set({ sections }).where(eq(users.id, user.id));
    res.json({ ok: true });
  }),
);

// Rejects a pending request, or removes access from an approved user. They can request again.
accessRequestsRouter.post(
  "/:id/reject",
  asyncHandler(async (req, res) => {
    const user = await getUserOr404(req.params.id);
    await db.update(users).set({ status: "REJECTED" }).where(eq(users.id, user.id));
    await signOutEverywhere(user.id);
    res.json({ ok: true });
  }),
);
