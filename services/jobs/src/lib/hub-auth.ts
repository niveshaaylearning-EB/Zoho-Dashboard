import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Running inside the Niveshaay app ("hub mode"): set by the app that starts this server
 * (apps/api/src/lib/jobsEngine.ts). The server then listens on 127.0.0.1 only and the app forwards
 * each request after its own sign-in check, with TRUSTED_PROXY_SECRET and the signed-in person's
 * e-mail. This app's own password login is switched off.
 *
 * Jobs is PRIVATE TO ONE PERSON: TRUSTED_OWNER_EMAIL. A request is accepted only if it carries the
 * secret AND that exact e-mail, so even a request that somehow got past the app for someone else
 * (another admin included) is refused here too.
 */
export function hubMode(): boolean {
  return Boolean(process.env.TRUSTED_PROXY_SECRET);
}

const digest = (s: string) => createHash("sha256").update(s).digest();

/** The request came from the Niveshaay app, for the Jobs owner. */
export function hubRequestAllowed(headers: Headers): boolean {
  const secret = process.env.TRUSTED_PROXY_SECRET ?? "";
  const owner = (process.env.TRUSTED_OWNER_EMAIL ?? "").trim().toLowerCase();
  if (secret.length < 32 || !owner.includes("@")) return false;
  const sent = headers.get("x-internal-secret") ?? "";
  if (!timingSafeEqual(digest(sent), digest(secret))) return false;
  return (headers.get("x-user-email") ?? "").trim().toLowerCase() === owner;
}

/** The address (inside the frame) of the app that frames this one, for its theme messages. */
export function hubWebOrigin(): string | null {
  return hubMode() ? process.env.HUB_WEB_ORIGIN || null : null;
}
