import crypto from "node:crypto";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { db, authCodes } from "@crm/db";
import { env } from "../config/env.js";

export type AuthCodePurpose = "LOGIN" | "EMAIL_VERIFY" | "PHONE_VERIFY";

const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;

// Keyed hash so a leaked auth_codes table can't be brute-forced back to codes offline.
function hashCode(code: string): string {
  return crypto.createHmac("sha256", env.JWT_SECRET).update(code).digest("hex");
}

/**
 * Issues a fresh 6-digit code for this email + purpose (+ phone, for PHONE_VERIFY). Any earlier
 * unused code for the same email + purpose is retired, so only the latest one sent ever works.
 */
export async function issueAuthCode(email: string, purpose: AuthCodePurpose, phone?: string): Promise<string> {
  const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
  await db
    .update(authCodes)
    .set({ usedAt: new Date() })
    .where(and(eq(authCodes.email, email), eq(authCodes.purpose, purpose), isNull(authCodes.usedAt)));
  await db.insert(authCodes).values({
    email,
    purpose,
    phone: phone ?? null,
    codeHash: hashCode(code),
    expiresAt: new Date(Date.now() + CODE_TTL_MS),
  });
  return code;
}

/**
 * Checks a code against the latest live one for this email + purpose (+ phone). A correct code
 * is consumed; a wrong one counts against MAX_ATTEMPTS, after which that code stops working and
 * a new one has to be requested.
 */
export async function verifyAuthCode(email: string, purpose: AuthCodePurpose, code: string, phone?: string): Promise<boolean> {
  const [latest] = await db
    .select()
    .from(authCodes)
    .where(
      and(
        eq(authCodes.email, email),
        eq(authCodes.purpose, purpose),
        isNull(authCodes.usedAt),
        gt(authCodes.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(authCodes.createdAt))
    .limit(1);
  if (!latest || latest.attempts >= MAX_ATTEMPTS) return false;
  if (phone !== undefined && latest.phone !== phone) return false;

  const submitted = Buffer.from(hashCode(code.trim()));
  const expected = Buffer.from(latest.codeHash);
  if (submitted.length === expected.length && crypto.timingSafeEqual(submitted, expected)) {
    await db.update(authCodes).set({ usedAt: new Date() }).where(eq(authCodes.id, latest.id));
    return true;
  }
  await db.update(authCodes).set({ attempts: latest.attempts + 1 }).where(eq(authCodes.id, latest.id));
  return false;
}
