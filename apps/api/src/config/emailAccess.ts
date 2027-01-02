import type { NextFunction, Request, Response } from "express";
import { isWhatsappUser, WHATSAPP_USER_EMAILS } from "./whatsappAccess.js";

// ╔══════════════════════════════════════════════════════════════════════════════════════════╗
// ║  THE EMAIL SECTION (research.smallcase@ inbox, with replies) IS PRIVATE TO THE SAME TWO  ║
// ║  PEOPLE AS WHATSAPP: jay.chaudhari@niveshaay.com AND pari.patel@niveshaay.com.            ║
// ║                                                                                          ║
// ║  - Not other admins. Not grantable on Access requests (not in SECTIONS, packages/shared),║
// ║    and not set from the environment.                                                     ║
// ║  - Everyone else gets 404 Not found from /api/email, as if it didn't exist, and never    ║
// ║    sees the Email card on the home page.                                                 ║
// ╚══════════════════════════════════════════════════════════════════════════════════════════╝
export const EMAIL_USER_EMAILS: readonly string[] = WHATSAPP_USER_EMAILS;

/** True only for those two people (same check as WhatsApp: session and approved account both match). */
export const isEmailUser = isWhatsappUser;

/** After requireAuth: anyone but the two Email users gets 404, as if the section didn't exist. */
export async function requireEmailUser(req: Request, res: Response, next: NextFunction) {
  try {
    if (!(await isEmailUser(req.user))) return res.status(404).json({ error: "Not found" });
    next();
  } catch (err) {
    next(err);
  }
}
