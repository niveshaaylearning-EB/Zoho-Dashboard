import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";

/** Cron endpoints accept `Authorization: Bearer <CRON_SECRET>` (Vercel Cron sends exactly this). */
export function cronAuthorized(authHeader: string | null): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16 || !authHeader) return false;
  const a = createHash("sha256").update(authHeader).digest();
  const b = createHash("sha256").update(`Bearer ${secret}`).digest();
  return timingSafeEqual(a, b);
}
