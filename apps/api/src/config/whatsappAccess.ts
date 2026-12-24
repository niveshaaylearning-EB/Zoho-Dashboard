import { eq, inArray } from "drizzle-orm";
import type { NextFunction, Request, Response } from "express";
import { db, users } from "@crm/db";

// ╔══════════════════════════════════════════════════════════════════════════════════════════╗
// ║  THE WHATSAPP SECTION IS PRIVATE TO TWO PEOPLE: jay.chaudhari@niveshaay.com AND           ║
// ║  pari.patel@niveshaay.com, AND NOBODY ELSE.                                               ║
// ║                                                                                          ║
// ║  - Not other admins. Not grantable on Access requests (WHATSAPP is deliberately NOT in   ║
// ║    SECTIONS, packages/shared), and not set from the environment.                         ║
// ║  - Everyone else gets 404 Not found from /api/whatsapp, as if it didn't exist, and never  ║
// ║    sees the WhatsApp card on the home page.                                              ║
// ╚══════════════════════════════════════════════════════════════════════════════════════════╝
export const WHATSAPP_USER_EMAILS: readonly string[] = ["jay.chaudhari@niveshaay.com", "pari.patel@niveshaay.com"];

function isWhatsappEmail(email: string | undefined | null): boolean {
  return WHATSAPP_USER_EMAILS.includes((email ?? "").trim().toLowerCase());
}

/**
 * True only for those two people: the signed-in session's e-mail AND the account it belongs to in
 * the database must both be one of WHATSAPP_USER_EMAILS, and that account must be approved.
 */
export async function isWhatsappUser(user: { id: string; email: string } | undefined): Promise<boolean> {
  if (!user || !isWhatsappEmail(user.email)) return false;
  const [row] = await db.select({ email: users.email, status: users.status }).from(users).where(eq(users.id, user.id)).limit(1);
  return Boolean(row && isWhatsappEmail(row.email) && row.email === user.email.trim().toLowerCase() && row.status === "APPROVED");
}

/** After requireAuth: anyone but the two WhatsApp users gets 404, as if the section didn't exist. */
export async function requireWhatsappUser(req: Request, res: Response, next: NextFunction) {
  try {
    if (!(await isWhatsappUser(req.user))) return res.status(404).json({ error: "Not found" });
    next();
  } catch (err) {
    next(err);
  }
}

/** The two people's dashboard accounts (for "assign to" and for showing who replied). */
export async function whatsappTeam(): Promise<{ id: string; name: string; email: string }[]> {
  const rows = await db
    .select({ id: users.id, name: users.name, email: users.email, status: users.status })
    .from(users)
    .where(inArray(users.email, [...WHATSAPP_USER_EMAILS]));
  return rows.filter((r) => r.status === "APPROVED").map(({ id, name, email }) => ({ id, name, email }));
}
