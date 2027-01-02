import { env } from "../../config/env.js";

/**
 * DoubleTick public API (https://docs.doubletick.io) for the WhatsApp section's second business
 * number (DOUBLETICK_WABA_NUMBER). The same account and key also send the dashboard's login codes,
 * the distributor section's templates and the PF performance dashboard's updates, so this file only
 * READS chats and sends replies, files and approved templates: it never changes DoubleTick settings,
 * templates or webhooks. Calls go out one at a time with a short gap, to stay light on the shared key.
 *
 * Checked on the live account (2026-12-25): reading a chat does NOT mark it read in DoubleTick.
 */

const BASE = "https://public.doubletick.io";
const GAP_MS = 250;
const TIMEOUT_MS = 20_000;

export class DoubletickError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export const doubletickConfigured = () => Boolean(env.DOUBLETICK_API_KEY);
export const digitsOf = (s: string | number | null | undefined) => String(s ?? "").replace(/\D/g, "");
export const ourNumber = () => digitsOf(env.DOUBLETICK_WABA_NUMBER);

// One call at a time, with a gap between them (the key is shared with production senders). Sends
// someone is waiting for go ahead of the background reads (chat lists, message refreshes).
const urgentJobs: (() => Promise<void>)[] = [];
const normalJobs: (() => Promise<void>)[] = [];
let pumping = false;
let lastAt = 0;
function queued<T>(fn: () => Promise<T>, urgent = false): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    (urgent ? urgentJobs : normalJobs).push(async () => {
      try {
        resolve(await fn());
      } catch (err) {
        reject(err);
      }
    });
    void pump();
  });
}

async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    for (let job = urgentJobs.shift() ?? normalJobs.shift(); job; job = urgentJobs.shift() ?? normalJobs.shift()) {
      const wait = lastAt + GAP_MS - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      try {
        await job();
      } finally {
        lastAt = Date.now();
      }
    }
  } finally {
    pumping = false;
  }
}

async function call(
  method: "GET" | "POST",
  path: string,
  opts: { query?: Record<string, string | number | undefined>; body?: unknown; form?: FormData; urgent?: boolean; timeoutMs?: number } = {},
): Promise<Response> {
  if (!doubletickConfigured()) throw new DoubletickError(503, "DoubleTick isn't set up (DOUBLETICK_API_KEY)");
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
  return queued(() =>
    fetch(url, {
      method,
      headers: {
        Authorization: env.DOUBLETICK_API_KEY,
        Accept: "application/json",
        // A form (file upload) sets its own multipart Content-Type, with the boundary.
        ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
      signal: AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS),
    }),
    opts.urgent,
  );
}

async function json<T>(method: "GET" | "POST", path: string, opts: Parameters<typeof call>[2] = {}): Promise<T> {
  const res = await call(method, path, opts);
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const d = data as { message?: string; error?: string; errorMessage?: string } | null;
    throw new DoubletickError(res.status, d?.message || d?.errorMessage || d?.error || `DoubleTick answered ${res.status}`);
  }
  return data as T;
}

// ── Shapes (only the fields used) ────────────────────────────────────────────────────────────────
export interface DtChat {
  chatType?: string;
  name?: string | null;
  phoneNumber?: string | null;
  isDone?: boolean;
  unreadCount?: number;
  chatUpdatedTime?: number;
  lastMessageTime?: number;
  latestCustomerMessageTime?: number | null;
  assignedUserName?: string | null;
  dateCreated?: string;
  wabaNumber?: string;
}

export interface DtMessage {
  id: string;
  messageOriginType?: "CUSTOMER" | "USER" | "SYSTEM" | string;
  messageTime?: number;
  senderId?: string | null;
  senderUser?: { name?: string | null } | null;
  sentCount?: number;
  deliveryCount?: number;
  readCount?: number;
  erroredCount?: number;
  errorCode?: string | null;
  message?: {
    messageType?: string;
    text?: string;
    caption?: string;
    fileUrl?: string;
    fileName?: string;
    fileType?: string;
    size?: number;
    width?: number;
    height?: number;
    duration?: number;
    templateMessage?: DtTemplateMessage;
  } | null;
}

interface DtTemplatePart {
  data?: { type?: string; text?: string; otp?: string; otp_type?: string; url?: string }[];
}
export interface DtTemplateMessage {
  header?: DtTemplatePart;
  body?: DtTemplatePart;
  footer?: DtTemplatePart;
  button?: DtTemplatePart;
}

// ── Reading ──────────────────────────────────────────────────────────────────────────────────────
/** The inbox of our number, newest message first. Paging: the previous page's nextChatId + nextChatTimestamp. */
export async function listChats(page?: { nextChatId: string; nextChatTimestamp: number }) {
  return json<{ chats?: DtChat[]; paginationOptions?: { hasMoreChats?: boolean; nextChatId?: string; nextChatTimestamp?: number } }>("GET", "/chats", {
    query: { wabaNumber: ourNumber(), limit: 100, nextChatId: page?.nextChatId, nextChatTimestamp: page?.nextChatTimestamp },
  });
}

/** DD-MM-YYYY in India time (DoubleTick reads dates in the account owner's time zone). */
function ddmmyyyy(d: Date): string {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "2-digit", year: "numeric" }).formatToParts(d);
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${get("day")}-${get("month")}-${get("year")}`;
}

/** A chat's messages (newest first, all of them unless `since` is given; whole days, India time). */
export async function chatMessages(customerDigits: string, since?: Date): Promise<DtMessage[]> {
  try {
    const r = await json<{ messages?: DtMessage[] }>("GET", "/chat-messages", {
      query: { wabaNumber: ourNumber(), customerNumber: customerDigits, startDate: since ? ddmmyyyy(since) : undefined },
    });
    return r.messages ?? [];
  } catch (err) {
    if (err instanceof DoubletickError && err.status === 404) return []; // no such chat (yet)
    throw err;
  }
}

// ── Sending ──────────────────────────────────────────────────────────────────────────────────────
/** A free-form reply (only within 24 h of the customer's last message). Returns DoubleTick's message id. */
export async function sendText(toDigits: string, text: string): Promise<string> {
  const r = await json<{ status?: string; messageId?: string; errorMessage?: string }>("POST", "/whatsapp/message/text", {
    urgent: true,
    body: { to: `+${toDigits}`, from: `+${ourNumber()}`, content: { text } },
  });
  if (!r?.messageId || !["SENT", "ENQUEUED", "DELIVERED"].includes(String(r.status))) {
    throw new DoubletickError(502, r?.errorMessage || `DoubleTick did not accept the message (${r?.status ?? "no status"})`);
  }
  return r.messageId;
}

export interface Template {
  name: string;
  language: string;
  /** The body's variable names, in order (e.g. ["First Name"]). */
  variables: string[];
  text: string;
}

let templateCache: { at: number; items: Template[] } | null = null;

/**
 * Approved UTILITY templates of our number that can be sent from the dashboard: text only (no image /
 * video / document header to attach, no buttons with their own variables). Login-code
 * (AUTHENTICATION) and MARKETING templates are never offered. Cached for 10 minutes.
 */
export async function sendableTemplates(force = false): Promise<Template[]> {
  if (!force && templateCache && Date.now() - templateCache.at < 10 * 60_000) return templateCache.items;
  type Raw = {
    name: string;
    language?: string;
    category?: string;
    status?: string;
    wabaPhoneNumber?: string;
    components?: { type?: string; format?: string; text?: string; variables?: { name?: string }[]; buttons?: { url?: string; example?: unknown }[] }[];
  };
  const raw = await json<Raw[]>("GET", "/v2/templates");
  const items: Template[] = [];
  for (const t of raw ?? []) {
    if (t.status !== "APPROVED" || t.category !== "UTILITY") continue;
    if (t.wabaPhoneNumber && digitsOf(t.wabaPhoneNumber) !== ourNumber()) continue;
    const comps = Object.fromEntries((t.components ?? []).map((c) => [c.type ?? "", c]));
    const header = comps.HEADER;
    if (header && header.format && header.format !== "TEXT") continue; // needs a file
    if (header?.variables?.length) continue;
    if ((comps.BUTTONS?.buttons ?? []).some((b) => /\{\{/.test(b.url ?? ""))) continue;
    const body = comps.BODY;
    if (!body?.text) continue;
    items.push({
      name: t.name,
      language: t.language || "en",
      variables: (body.variables ?? []).map((v, i) => v.name || `Variable${i + 1}`),
      text: [header?.text, body.text, comps.FOOTER?.text].filter(Boolean).join("\n\n"),
    });
  }
  items.sort((a, b) => a.name.localeCompare(b.name));
  templateCache = { at: Date.now(), items };
  return items;
}

/** Sends an approved template with its variables. Returns DoubleTick's message id. */
export async function sendTemplate(toDigits: string, t: Template, values: string[]): Promise<string> {
  const r = await json<{ messages?: { status?: string; messageId?: string; errorMessage?: string }[] }>("POST", "/whatsapp/message/template", {
    urgent: true,
    body: {
      messages: [
        {
          from: `+${ourNumber()}`,
          to: `+${toDigits}`,
          content: { templateName: t.name, language: t.language, templateData: { body: { placeholders: values } } },
        },
      ],
    },
  });
  const m = r?.messages?.[0];
  if (!m?.messageId || !["SENT", "ENQUEUED", "DELIVERED"].includes(String(m.status))) {
    throw new DoubletickError(502, m?.errorMessage || `DoubleTick did not accept the template (${m?.status ?? "no status"})`);
  }
  return m.messageId;
}

// ── Sending a file (from the dashboard's attach button) ─────────────────────────────────────────
/**
 * Uploads a file to DoubleTick's own storage (POST /media/upload, multipart field "file") and returns
 * the link to send it with. DoubleTick deletes the file after a day, so it is sent straight away. The
 * file never sits at a public link on our own server.
 */
export async function uploadMedia(data: Buffer, fileName: string, mimeType: string): Promise<string> {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(data)], { type: mimeType }), fileName);
  const r = await json<{ mediaUrl?: string }>("POST", "/media/upload", { form, urgent: true, timeoutMs: 90_000 });
  if (!r?.mediaUrl || !/^https:\/\//.test(r.mediaUrl)) throw new DoubletickError(502, "DoubleTick did not return a link for the uploaded file");
  return r.mediaUrl;
}

export type MediaKind = "image" | "video" | "document";

/** Sends an uploaded file (only within 24 h of the customer's last message). Returns DoubleTick's message id. */
export async function sendMedia(toDigits: string, kind: MediaKind, mediaUrl: string, opts: { caption?: string; fileName?: string } = {}): Promise<string> {
  const content: Record<string, string> = { mediaUrl };
  if (opts.caption) content.caption = opts.caption;
  if (kind === "document" && opts.fileName) content.filename = opts.fileName.slice(0, 240);
  const r = await json<{ status?: string; messageId?: string; errorMessage?: string }>("POST", `/whatsapp/message/${kind}`, {
    urgent: true,
    body: { to: `+${toDigits}`, from: `+${ourNumber()}`, content },
  });
  if (!r?.messageId || !["SENT", "ENQUEUED", "DELIVERED"].includes(String(r.status))) {
    throw new DoubletickError(502, r?.errorMessage || `DoubleTick did not accept the file (${r?.status ?? "no status"})`);
  }
  return r.messageId;
}

// ── Files (photos, voice notes, videos, documents customers send) ────────────────────────────────
/** Only DoubleTick's own file storage can be fetched through the dashboard. */
export function isDoubletickFileUrl(url: string | undefined | null): boolean {
  try {
    const u = new URL(String(url));
    return u.protocol === "https:" && (u.hostname === "doubletick.io" || u.hostname.endsWith(".doubletick.io"));
  } catch {
    return false;
  }
}

/**
 * The file, streamed on by the caller; `range` is passed through so videos can be scrubbed.
 * DoubleTick's storage answers 403 unless the request carries the account's API key (as on its API).
 * The key goes only to DoubleTick's own hosts: a redirect is followed by hand, and the key is sent
 * on only if the next address is DoubleTick's too.
 */
export async function fetchFile(url: string, range?: string): Promise<Response> {
  if (!isDoubletickFileUrl(url)) throw new DoubletickError(400, "Not a DoubleTick file");
  const signal = AbortSignal.timeout(60_000);
  let next = url;
  for (let hop = 0; hop < 4; hop++) {
    const ours = isDoubletickFileUrl(next);
    if (!ours && !next.startsWith("https://")) break;
    const headers: Record<string, string> = {};
    if (range) headers.Range = range;
    if (ours && env.DOUBLETICK_API_KEY) headers.Authorization = env.DOUBLETICK_API_KEY;
    const r = await fetch(next, { headers, redirect: "manual", signal });
    const to = r.status >= 300 && r.status < 400 ? r.headers.get("location") : null;
    if (!to) return r;
    await r.body?.cancel().catch(() => {});
    next = new URL(to, next).toString();
  }
  throw new DoubletickError(404, "The file is no longer available");
}
