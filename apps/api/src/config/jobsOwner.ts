import { eq } from "drizzle-orm";
import { db, users } from "@crm/db";

// ╔══════════════════════════════════════════════════════════════════════════════════════════╗
// ║  JOBS IS PRIVATE TO ONE PERSON: jay.chaudhari@niveshaay.com, AND NOBODY ELSE.             ║
// ║                                                                                          ║
// ║  - Not other admins, and not ADMIN_EMAIL if it is ever changed to someone else.          ║
// ║  - Not grantable on Access requests: JOBS is deliberately NOT in SECTIONS               ║
// ║    (packages/shared), so sectionsFor() and users.sections never give it to anyone.       ║
// ║  - Not set from the environment, so no server setting can hand it to someone else.       ║
// ║  - Everyone else gets 404 Not found from /jobs-app, as if Jobs didn't exist, and never   ║
// ║    sees the Jobs card on the home page.                                                  ║
// ║  - The Jobs engine checks the same e-mail again on every request (TRUSTED_OWNER_EMAIL).  ║
// ╚══════════════════════════════════════════════════════════════════════════════════════════╝
export const JOBS_OWNER_EMAIL = "jay.chaudhari@niveshaay.com";

/** For showing the Jobs card only; the routes use isJobsOwner (which also checks the database). */
export function isJobsOwnerEmail(email: string | undefined | null): boolean {
  return (email ?? "").trim().toLowerCase() === JOBS_OWNER_EMAIL;
}

/**
 * True only for the Jobs owner: the signed-in session's e-mail AND the account it belongs to in the
 * database must both be JOBS_OWNER_EMAIL, and that account must not be rejected or pending.
 */
export async function isJobsOwner(user: { id: string; email: string } | undefined): Promise<boolean> {
  if (!user || !isJobsOwnerEmail(user.email)) return false;
  const [row] = await db.select({ email: users.email, status: users.status }).from(users).where(eq(users.id, user.id)).limit(1);
  return Boolean(row && isJobsOwnerEmail(row.email) && row.status === "APPROVED");
}
