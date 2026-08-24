import crypto from "node:crypto";
import { env } from "../config/env.js";
import { getPublicBaseUrl } from "./tunnelManager.js";

const TTL_MS = 30 * 60 * 1000;

function sign(payload: string): string {
  return crypto.createHmac("sha256", env.JWT_SECRET).update(payload).digest("hex");
}

/** Short-lived signed token so Zoho's servers can fetch rendered content without our session cookie. */
export function createContentToken(jobId: string, channel: "email"): string {
  const expiresAt = Date.now() + TTL_MS;
  const payload = `${jobId}:${channel}:${expiresAt}`;
  return `${expiresAt}.${sign(payload)}`;
}

export function verifyContentToken(jobId: string, channel: "email", token: string): boolean {
  const [expiresAtRaw, signature] = token.split(".");
  const expiresAt = Number(expiresAtRaw);
  if (!expiresAt || !signature || Date.now() > expiresAt) return false;
  const expected = sign(`${jobId}:${channel}:${expiresAt}`);
  const sigBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expected);
  return sigBuf.length === expectedBuf.length && crypto.timingSafeEqual(sigBuf, expectedBuf);
}

export function buildContentUrl(jobId: string, channel: "email"): string {
  const token = createContentToken(jobId, channel);
  return `${getPublicBaseUrl()}/api/communications/${jobId}/content/${channel}?token=${token}`;
}
