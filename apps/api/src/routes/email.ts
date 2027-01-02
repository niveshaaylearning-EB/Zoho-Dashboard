import { Router, type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import multer from "multer";
import { z } from "zod";
import { auditLogs, db } from "@crm/db";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { env } from "../config/env.js";
import { clientStatusForEmails, normEmail, type ClientStatus } from "../whatsapp/clientStatus.js";
import { loadContactBlocker } from "../services/suppressionService.js";

/**
 * The Email section: the research.smallcase@niveshaay.com mailbox — its folders, every email as it
 * was sent (HTML, signatures, pictures), replies from the same mailbox in the same thread, and who
 * each sender is in the client file.
 *
 * Mounted behind requireAuth + requireEmailUser (config/emailAccess.ts): two people only; anyone else
 * gets 404 before reaching here. The mailbox itself is reached through the Email tracker engine
 * (services/email-tracker/mail_api.py), which holds the mailbox sign-in; the engine's password is
 * added here, server-side, and only the fixed requests below are ever passed on, with every input
 * checked first. The browser never sees a Graph address, a folder id or the sign-in.
 */
export const emailRouter = Router();

// When the mailbox fails or refuses. Not 502/503: the hosting proxy (Easypanel) swaps those for its own page.
const UPSTREAM = 424;
const FOLDERS = ["inbox", "complaints", "queries", "confirmation", "subscription", "sent", "drafts", "archive", "junk", "deleted"] as const;
const graphId = z.string().regex(/^[A-Za-z0-9+/=_-]{16,512}$/, "Not a valid email id");
const MAX_FILE = 25 * 1024 * 1024;

const engineAuth = () => `Basic ${Buffer.from(`niveshaay-app:${env.EMAIL_TRACKER_SECRET}`).toString("base64")}`;

async function engine(path: string, init: { method?: "GET" | "POST"; body?: unknown; timeoutMs?: number } = {}): Promise<globalThis.Response> {
  if (!env.EMAIL_TRACKER_ENABLED || !env.EMAIL_TRACKER_SECRET) throw new HttpError(UPSTREAM, "The mailbox isn't connected on this server.");
  try {
    return await fetch(`http://127.0.0.1:${env.EMAIL_TRACKER_PORT}${path}`, {
      method: init.method ?? "GET",
      headers: { Authorization: engineAuth(), "X-Dashboard": "1", ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(init.timeoutMs ?? 45_000),
    });
  } catch {
    throw new HttpError(UPSTREAM, "The mailbox is starting up or unavailable — try again in a minute.");
  }
}

async function engineJson<T>(path: string, init?: Parameters<typeof engine>[1]): Promise<T> {
  const r = await engine(path, init);
  let data: unknown = null;
  try {
    data = await r.json();
  } catch {
    /* no body */
  }
  if (!r.ok) {
    const detail = (data as { detail?: string } | null)?.detail ?? "The mailbox didn't answer properly.";
    throw new HttpError(r.status === 400 || r.status === 404 || r.status === 410 ? r.status : UPSTREAM, detail);
  }
  return data as T;
}

const qs = (o: Record<string, string | undefined>) =>
  new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => Boolean(e[1]))).toString();

// ── Shapes from the engine ──────────────────────────────────────────────────────────────────────
interface Person {
  name: string | null;
  address: string | null;
}
interface Item {
  id: string;
  counterpart: Person;
  fromUs: boolean;
  [k: string]: unknown;
}
interface ThreadMessage extends Item {
  copies: { id: string; folder: string | null; isRead: boolean }[];
  attachments: { id: string; name: string; type: string; size: number; inline: boolean; contentId: string | null; kind: string }[];
}

/** Who each email is with, in the client file (null = not known yet, or not a client). */
function withClients<T extends Item>(items: T[]): (T & { client: ClientStatus | null; clientPending: boolean })[] {
  const of = clientStatusForEmails(items.map((i) => i.counterpart?.address ?? null));
  return items.map((i) => {
    const s = of.get(i.counterpart?.address ?? "");
    return { ...i, client: s ?? null, clientPending: s === undefined };
  });
}

// ── Status and folders (polled by the page: kept for a few seconds) ─────────────────────────────
let statusCache: { at: number; v: unknown } | null = null;
emailRouter.get(
  "/status",
  asyncHandler(async (_req, res) => {
    if (!statusCache || Date.now() - statusCache.at > 60_000) statusCache = { at: Date.now(), v: await engineJson("/mail/status") };
    res.json(statusCache.v);
  }),
);

let foldersCache: { at: number; v: unknown } | null = null;
emailRouter.get(
  "/folders",
  asyncHandler(async (req, res) => {
    const fresh = req.query.fresh === "1";
    if (fresh || !foldersCache || Date.now() - foldersCache.at > 15_000) foldersCache = { at: Date.now(), v: await engineJson("/mail/folders") };
    res.json(foldersCache.v);
  }),
);

// ── A folder's emails ────────────────────────────────────────────────────────────────────────────
const listQuery = z.object({
  folder: z.enum(FOLDERS),
  cursor: z.string().regex(/^[A-Za-z0-9_-]{10,64}$/).optional(),
  q: z.string().trim().max(120).optional(),
  unread: z.enum(["0", "1"]).optional(),
});
emailRouter.get(
  "/messages",
  asyncHandler(async (req, res) => {
    const p = listQuery.parse(req.query);
    const page = await engineJson<{ items: Item[]; next: string | null }>(
      `/mail/messages?${qs({ folder: p.folder, cursor: p.cursor, q: p.q || undefined, unread: p.unread === "1" ? "1" : undefined })}`,
    );
    res.json({ items: withClients(page.items), next: page.next });
  }),
);

// ── One conversation ─────────────────────────────────────────────────────────────────────────────
emailRouter.get(
  "/thread",
  asyncHandler(async (req, res) => {
    const id = graphId.parse(req.query.id);
    const conv = req.query.conv === undefined ? undefined : graphId.parse(req.query.conv);
    const t = await engineJson<{ mailbox: string; subject: string; messages: ThreadMessage[]; more: boolean }>(`/mail/thread?${qs({ id, conv })}`);
    // The client: whoever last wrote to us in this thread (else whom we last wrote to).
    const them = [...t.messages].reverse().find((m) => !m.fromUs)?.counterpart ?? t.messages[t.messages.length - 1]?.counterpart ?? null;
    const address = normEmail(them?.address);
    const client = address ? clientStatusForEmails([address]).get(address) : undefined;
    const blocker = await loadContactBlocker().catch(() => null);
    res.json({
      ...t,
      person: them,
      client: client ?? null,
      clientPending: Boolean(address) && client === undefined,
      suppressed: Boolean(address && blocker?.blocksEmail(address)),
    });
  }),
);

emailRouter.get(
  "/body",
  asyncHandler(async (req, res) => {
    const id = graphId.parse(req.query.id);
    res.json(await engineJson(`/mail/body?${qs({ id })}`));
  }),
);

// ── Attachments and pictures in emails ──────────────────────────────────────────────────────────
// Shown in the page only for types a browser shows safely; anything else is a download.
const SAFE_INLINE = /^(image\/(png|jpe?g|gif|webp|bmp)|application\/pdf|audio\/(mpeg|ogg|wav|mp4|aac)|video\/(mp4|webm|quicktime)|text\/plain)$/i;
emailRouter.get(
  "/attachment",
  asyncHandler(async (req, res) => {
    const m = graphId.parse(req.query.m);
    const a = graphId.parse(req.query.a);
    const r = await engine(`/mail/attachment?${qs({ m, a })}`, { timeoutMs: 120_000 });
    if (!r.ok) {
      const d = (await r.json().catch(() => null)) as { detail?: string } | null;
      throw new HttpError(r.status === 404 ? 404 : UPSTREAM, d?.detail ?? "The attachment couldn't be fetched.");
    }
    const type = decodeURIComponent(r.headers.get("x-attachment-type") ?? "").toLowerCase();
    const name = decodeURIComponent(r.headers.get("x-attachment-name") ?? "attachment").replace(/[^\w.\- ()]+/g, "_").slice(0, 150) || "attachment";
    const inline = SAFE_INLINE.test(type) && req.query.download !== "1";
    const buf = Buffer.from(await r.arrayBuffer());
    res.setHeader("Content-Type", inline ? (type === "text/plain" ? "text/plain; charset=utf-8" : type) : "application/octet-stream");
    res.setHeader("Content-Disposition", `${inline ? "inline" : "attachment"}; filename="${name}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self'; media-src 'self'");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.send(buf);
  }),
);

// ── Read, flag, move ──────────────────────────────────────────────────────────────────────────────
emailRouter.post(
  "/read",
  asyncHandler(async (req, res) => {
    const b = z.object({ ids: z.array(graphId).min(1).max(100), isRead: z.boolean() }).parse(req.body);
    res.json(await engineJson("/mail/read", { method: "POST", body: b }));
    foldersCache = null;
  }),
);

emailRouter.post(
  "/flag",
  asyncHandler(async (req, res) => {
    const b = z.object({ id: graphId, flagged: z.boolean() }).parse(req.body);
    res.json(await engineJson("/mail/flag", { method: "POST", body: b }));
  }),
);

emailRouter.post(
  "/move",
  asyncHandler(async (req, res) => {
    const b = z.object({ id: graphId, folder: z.enum(FOLDERS) }).parse(req.body);
    const out = await engineJson<{ ok: boolean; id: string | null }>("/mail/move", { method: "POST", body: b });
    foldersCache = null;
    await db.insert(auditLogs).values({ userId: req.user!.id, action: "email.move", entityType: "email_message", entityId: null, details: { folder: b.folder } });
    res.json(out);
  }),
);

// ── The saved signature (Outlook's, logo included), added under replies ───────────────────────
emailRouter.get(
  "/signature",
  asyncHandler(async (_req, res) => {
    res.json(await engineJson("/mail/signature", { timeoutMs: 60_000 }));
  }),
);
emailRouter.post(
  "/signature/refresh",
  asyncHandler(async (req, res) => {
    const out = await engineJson("/mail/signature/refresh", { method: "POST", body: {}, timeoutMs: 60_000 });
    await db.insert(auditLogs).values({ userId: req.user!.id, action: "email.signature_refresh", entityType: "email_signature", entityId: null, details: {} });
    res.json(out);
  }),
);

// ── Reply (or reply all), with files ────────────────────────────────────────────────────────────
const replyLimiter = rateLimit({
  windowMs: 60_000,
  limit: 15,
  keyGenerator: (req) => req.user?.id ?? "anon",
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many replies in a minute — wait a moment." },
});
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE, files: 10, fields: 5, fieldSize: 200 * 1024 } }).array("files", 10);
function receiveFiles(req: Request, res: Response, next: NextFunction) {
  upload(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") return next(new HttpError(413, "Each file can be at most 25 MB."));
    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_COUNT") return next(new HttpError(413, "At most 10 files in one reply."));
    next(new HttpError(400, "Couldn't read the reply. Try again."));
  });
}
emailRouter.post(
  "/reply",
  replyLimiter,
  receiveFiles,
  asyncHandler(async (req, res) => {
    const b = z
      .object({
        id: graphId,
        text: z.string().trim().min(1, "Write the reply first").max(50_000),
        replyAll: z.enum(["0", "1"]).optional(),
        signature: z.enum(["0", "1"]).optional(),
      })
      .parse(req.body);
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    const total = files.reduce((s, f) => s + f.size, 0);
    if (total > MAX_FILE) throw new HttpError(413, "The files together can be at most 25 MB.");
    const out = await engineJson<{ ok: boolean; to: Person[] }>("/mail/reply", {
      method: "POST",
      timeoutMs: 180_000,
      body: {
        id: b.id,
        text: b.text,
        replyAll: b.replyAll === "1",
        signature: b.signature !== "0",
        files: files.map((f) => ({
          name: f.originalname.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").slice(0, 150) || "file",
          contentType: /^[\w.+-]+\/[\w.+-]+$/.test(f.mimetype) ? f.mimetype : "application/octet-stream",
          contentBytes: f.buffer.toString("base64"),
        })),
      },
    });
    foldersCache = null;
    await db.insert(auditLogs).values({
      userId: req.user!.id,
      action: "email.reply",
      entityType: "email_message",
      entityId: null,
      details: { to: out.to.map((p) => p.address), replyAll: b.replyAll === "1", files: files.length },
    });
    res.json(out);
  }),
);
