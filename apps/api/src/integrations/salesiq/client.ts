import { env } from "../../config/env.js";

/**
 * Zoho SalesIQ REST API (v2), used only by the WhatsApp section (../../whatsapp/).
 *
 * One login: a Self Client refresh token (SALESIQ_REFRESH_TOKEN). Zoho refuses new access tokens
 * ("Access Denied") when too many are asked for in a few minutes, so one is kept for its whole
 * hour, only one request for a new one runs at a time, and after a refusal none is asked for again
 * for a minute. Nothing here ever logs a token or the secret.
 *
 * Tested against the real account (2026-12-24): conversations list/details, messages (oldest
 * first; from_time = only later ones), join (needed before a reply is passed on to WhatsApp when the
 * chat is another agent's), send operator message, attachment download.
 */

export class SalesiqError extends Error {
  constructor(public status: number, message: string, public code?: number | string) {
    super(message);
  }
}

export function salesiqConfigured(): boolean {
  return Boolean(env.SALESIQ_CLIENT_ID && env.SALESIQ_CLIENT_SECRET && env.SALESIQ_REFRESH_TOKEN);
}

let cached: { token: string; expiresAt: number } | null = null;
let minting: Promise<string> | null = null;
let refusedUntil = 0;

async function mintToken(): Promise<string> {
  if (Date.now() < refusedUntil) throw new SalesiqError(503, "Zoho is briefly refusing new sign-ins; trying again shortly");
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: env.SALESIQ_CLIENT_ID,
    client_secret: env.SALESIQ_CLIENT_SECRET,
    refresh_token: env.SALESIQ_REFRESH_TOKEN,
  });
  const res = await fetch(`https://${env.SALESIQ_ACCOUNTS_DOMAIN}/oauth/v2/token`, {
    method: "POST",
    body,
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !data.access_token) {
    refusedUntil = Date.now() + 60_000;
    throw new SalesiqError(503, `SalesIQ sign-in failed: ${data.error ?? res.status}`);
  }
  cached = { token: data.access_token, expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 };
  return cached.token;
}

async function accessToken(): Promise<string> {
  if (!salesiqConfigured()) throw new SalesiqError(503, "SalesIQ is not set up (SALESIQ_CLIENT_ID / SECRET / REFRESH_TOKEN)");
  if (cached && cached.expiresAt > Date.now() + 120_000) return cached.token;
  minting ??= mintToken().finally(() => {
    minting = null;
  });
  return minting;
}

type Query = Record<string, string | number | undefined>;

async function call(method: "GET" | "POST" | "PUT", path: string, opts: { query?: Query; body?: unknown; form?: () => FormData; timeoutMs?: number } = {}): Promise<Response> {
  const url = new URL(`https://${env.SALESIQ_API_HOST}/api/v2/${encodeURIComponent(env.SALESIQ_PORTAL)}${path}`);
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
  for (let attempt = 0; ; attempt++) {
    const token = await accessToken();
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Zoho-oauthtoken ${token}`,
        // A form (file upload) sets its own multipart Content-Type, with the boundary. It is built
        // afresh for each attempt, as a body can only be sent once.
        ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: opts.form ? opts.form() : opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    });
    // An access token Zoho no longer accepts (revoked, or the clock drifted): get a new one, once.
    if (res.status === 401 && attempt === 0) {
      cached = null;
      continue;
    }
    return res;
  }
}

async function json<T>(method: "GET" | "POST" | "PUT", path: string, opts: { query?: Query; body?: unknown } = {}): Promise<T> {
  const res = await call(method, path, opts);
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = (data as { error?: { message?: string; code?: number } } | null)?.error;
    throw new SalesiqError(res.status, err?.message ?? `SalesIQ answered ${res.status}`, err?.code);
  }
  return data as T;
}

// ── Shapes (only the fields used) ────────────────────────────────────────────────────────────────
export interface SiqPerson {
  id?: string;
  name?: string;
  email?: string;
  type?: string;
  is_bot?: boolean;
}

export interface SiqConversation {
  id: string;
  status?: string;
  start_time?: string;
  last_modified_time?: string;
  chat_status?: { state_key?: string; status_key?: string; label?: string };
  attender?: SiqPerson;
  owner?: SiqPerson;
  participants?: SiqPerson[];
  department?: { id?: string; name?: string };
  routing_rule_name?: string;
  last_message_info?: { time?: string; type?: string; sender?: { type?: string; name?: string }; message?: { text?: string } };
  visitor?: {
    name?: string;
    phone?: string;
    email?: string;
    channel_details?: { channel?: string; source?: string };
    people?: { primary_phone?: { e164_format?: string } };
  };
}

export interface SiqMessage {
  id: string;
  time: string;
  type?: string;
  third_party_msgid?: string;
  is_read?: boolean;
  sender?: { id?: string; name?: string; type?: string; is_bot?: boolean };
  message?: {
    text?: string;
    formatted_text?: string;
    message?: string;
    mode?: string;
    comment?: string;
    file?: { name?: string; type?: string; size?: string | number; attachment_id?: string; id?: string; dimensions?: { width?: string; height?: string } };
  };
}

interface ListResponse<T> {
  data?: T[];
  more_data_available?: boolean;
}

// ── Calls ────────────────────────────────────────────────────────────────────────────────────────
/** Newest first. Paging: index (1-based position) or to_time (ms; only older ones). Max limit 99. */
export async function listConversations(query: { limit?: number; index?: number; to_time?: number }): Promise<ListResponse<SiqConversation>> {
  return json("GET", "/conversations", { query: { limit: query.limit ?? 99, index: query.index, to_time: query.to_time } });
}

export async function getConversation(id: string): Promise<SiqConversation | null> {
  const r = await json<{ data?: SiqConversation }>("GET", `/conversations/${encodeURIComponent(id)}`);
  return r.data ?? null;
}

/** Oldest first; from_time (ms) = only messages from that time on. Max limit 100. */
export async function listMessages(id: string, query: { from_time?: number; limit?: number }): Promise<ListResponse<SiqMessage>> {
  return json("GET", `/conversations/${encodeURIComponent(id)}/messages`, { query: { limit: query.limit ?? 100, from_time: query.from_time } });
}

/** Puts this login in the chat. Without it, a reply to another agent's chat is saved in SalesIQ but never reaches WhatsApp. */
export async function joinConversation(id: string): Promise<void> {
  const res = await call("POST", `/conversations/${encodeURIComponent(id)}/join`, { body: {} });
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string; code?: number } } | null;
    throw new SalesiqError(res.status, data?.error?.message ?? `SalesIQ answered ${res.status}`, data?.error?.code);
  }
}

/** Accepts a chat that is waiting for an operator, as this login. SalesIQ refuses (code 6146) once it no longer waits. */
export async function pickupConversation(id: string): Promise<void> {
  const res = await call("PUT", `/conversations/${encodeURIComponent(id)}/pickup`, { body: {} });
  const data = (await res.json().catch(() => null)) as { error?: { message?: string; code?: number } } | null;
  // SalesIQ can answer 200 with an error in the body, so the body is checked too.
  if (!res.ok || data?.error) {
    throw new SalesiqError(res.status, data?.error?.message ?? `SalesIQ answered ${res.status}`, data?.error?.code);
  }
}

export async function sendOperatorMessage(id: string, text: string): Promise<void> {
  const res = await call("POST", `/conversations/${encodeURIComponent(id)}/messages`, { body: { text } });
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string; code?: number } } | null;
    throw new SalesiqError(res.status, data?.error?.message ?? `SalesIQ answered ${res.status}`, data?.error?.code);
  }
}

/**
 * Shares a file in the chat as this login (Send Message (Operator): multipart, field "file", with an
 * optional "comment"; SalesIQ allows up to 50 MB). SalesIQ passes it on to the customer's WhatsApp.
 */
export async function sendOperatorFile(id: string, data: Buffer, fileName: string, mimeType: string, comment?: string): Promise<void> {
  const res = await call("POST", `/conversations/${encodeURIComponent(id)}/messages`, {
    form: () => {
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(data)], { type: mimeType }), fileName);
      if (comment) form.append("comment", comment);
      return form;
    },
    timeoutMs: 90_000,
  });
  const body = (await res.json().catch(() => null)) as { error?: { message?: string; code?: number } } | null;
  // As with pickup, an error can come back in a 200 answer's body, so the body is checked too.
  if (!res.ok || body?.error) {
    throw new SalesiqError(res.status, body?.error?.message ?? `SalesIQ answered ${res.status}`, body?.error?.code);
  }
}

/** The file of an attachment message, as SalesIQ serves it (the caller streams it on). */
export async function fetchAttachment(conversationId: string, attachmentId: string): Promise<Response> {
  return call("GET", `/conversations/${encodeURIComponent(conversationId)}/attachments/${encodeURIComponent(attachmentId)}`);
}
