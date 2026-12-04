import "server-only";
import { timingSafeEqual, createHash } from "node:crypto";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { hubMode, hubRequestAllowed } from "./hub-auth";
import { SESSION_COOKIE, SESSION_DAYS, signSession, verifySession } from "./auth-token";

export function authConfigured() {
  return Boolean(process.env.APP_PASSWORD && process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 32);
}

export function passwordMatches(input: string): boolean {
  const expected = process.env.APP_PASSWORD;
  if (!expected) return false;
  // Hash both sides so the comparison is constant-time regardless of length.
  const a = createHash("sha256").update(input).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function createSession() {
  const token = await signSession();
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_DAYS * 86400,
  });
}

export async function destroySession() {
  (await cookies()).delete(SESSION_COOKIE);
}

export async function isAuthenticated() {
  // Inside the Niveshaay app: the request must come from it, for the Jobs owner (lib/hub-auth.ts).
  if (hubMode()) return hubRequestAllowed(await headers());
  return verifySession((await cookies()).get(SESSION_COOKIE)?.value);
}

/** Call at the top of every server action and data route. */
export async function requireAuth() {
  if (await isAuthenticated()) return;
  // Inside the Niveshaay app there is no login page here: anyone else gets "not found".
  if (hubMode()) notFound();
  redirect("/login");
}
