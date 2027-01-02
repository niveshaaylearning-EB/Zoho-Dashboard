import http from "node:http";
import { Router, type NextFunction, type Request, type Response as ExpressResponse } from "express";
import rateLimit from "express-rate-limit";
import multer from "multer";
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { auditLogs, db, users, waConversations, waMessages, waSends } from "@crm/db";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { env } from "../config/env.js";
import { whatsappTeam } from "../config/whatsappAccess.js";
import { fetchAttachment, joinConversation, salesiqConfigured, SalesiqError, sendOperatorFile, sendOperatorMessage } from "../integrations/salesiq/client.js";
import {
  digitsOf,
  doubletickConfigured,
  DoubletickError,
  fetchFile,
  isDoubletickFileUrl,
  sendableTemplates,
  sendMedia,
  sendTemplate,
  sendText,
  uploadMedia,
  type Template,
} from "../integrations/doubletick/client.js";
import { loadContactBlocker } from "../services/suppressionService.js";
import { fetchMessages, recompute, refreshConversation } from "../whatsapp/sync.js";
import { dtId, ensureDtChat, isDtId } from "../whatsapp/doubletickSync.js";
import { whatsappSyncStatus } from "../whatsapp/scheduler.js";
import { clientStatusFor, type ClientStatus } from "../whatsapp/clientStatus.js";
import { syncCrmTeam } from "./crm.js";
import { checkOutgoingFile, MAX_FILE_BYTES } from "../whatsapp/outgoingFile.js";

/**
 * After a reply: fetch the chat again in the background (the message as SalesIQ / DoubleTick stored
 * it, who typed it, delivery ticks), so the person who sent it doesn't wait for that.
 */
function refreshSoon(id: string): void {
  for (const ms of [1500, 8000]) setTimeout(() => void fetchMessages(id).catch(() => undefined), ms).unref();
}

/**
 * A message DoubleTick has just taken (we have its id): stored at once so it shows straight away, with
 * the inbox fields updated. The next refresh fills in DoubleTick's own time and the delivery ticks.
 */
async function storeSentNow(
  id: string,
  messageId: string,
  text: string | null,
  userId: string,
  userName: string,
  file?: Record<string, unknown>,
): Promise<void> {
  const now = Date.now();
  await db
    .insert(waMessages)
    .values({ id: messageId, conversationId: id, timeMs: now, sentAt: new Date(now), senderType: "operator", kind: file ? "file" : "text", text, file: file ?? null, sentByUserId: userId, sentByName: userName })
    .onConflictDoNothing();
  const [cv] = await db
    .select({ cursor: waConversations.messageCursorMs, remote: waConversations.remoteModifiedMs })
    .from(waConversations)
    .where(eq(waConversations.id, id))
    .limit(1);
  await recompute(id, cv?.cursor ?? null, cv?.remote ?? null);
}

/**
 * The WhatsApp section's API: the chats of our two WhatsApp business numbers — one connected in Zoho
 * SalesIQ, one in DoubleTick — in one inbox (data in wa_* tables, refreshed by whatsapp/sync.ts and
 * whatsapp/doubletickSync.ts). A reply always goes out through the chat's own number and service.
 * Mounted behind requireAuth + requireWhatsappUser (config/whatsappAccess.ts): two people only, 404
 * for everyone else.
 *
 * Inbox groups (each chat is in exactly one; first match wins):
 *   resolved — closed on the dashboard (either number), and the customer hasn't written since
 *   pending  — OUR REPLY IS PENDING: the customer wrote last in an open chat; or wrote again after we
 *              closed it here; or wrote and nobody ever replied (also when SalesIQ/DoubleTick ended it)
 *   replied  — open, and we wrote last: waiting for the customer
 *   resolved — ended in SalesIQ/DoubleTick after we had replied (a closing "thank you" included)
 * Automated messages (login codes, daily updates) never count: "who wrote last" is real messages only.
 */
export const whatsappRouter = Router();

const WINDOW_MS = 24 * 3600_000; // WhatsApp: free-form replies only within 24 h of the customer's last message
const MAX_TEXT = 4000;
// When SalesIQ or DoubleTick fails or refuses. Not 502/503: the hosting proxy (Easypanel) swaps those
// answers for its own HTML error page, so the dashboard showed "Unexpected token '<' … is not valid
// JSON" instead of the real reason. 424 (Failed Dependency) reaches the browser as it is.
const UPSTREAM = 424;

type Channel = "salesiq" | "doubletick";
const NUMBERS: Record<Channel, { number: () => string; service: string; configured: () => boolean }> = {
  salesiq: { number: () => env.SALESIQ_WHATSAPP_NUMBER, service: "SalesIQ", configured: salesiqConfigured },
  doubletick: { number: () => env.DOUBLETICK_WABA_NUMBER, service: "DoubleTick", configured: doubletickConfigured },
};
const channelOf = (c: string | null | undefined): Channel => (c === "doubletick" ? "doubletick" : "salesiq");

// Closed from the dashboard, and the customer hasn't written since (a new message reopens it).
const closedHere = sql`(${waConversations.closedAt} is not null and (${waConversations.lastVisitorAt} is null or ${waConversations.lastVisitorAt} <= ${waConversations.closedAt}))`;
// Open in SalesIQ / DoubleTick themselves.
const serviceOpen = sql`(coalesce(${waConversations.stateKey}, '') <> 'end')`;
const answered = sql`(${waConversations.lastAgentAt} is not null)`;
const customerLast = sql`(${waConversations.lastMessageFrom} = 'visitor')`;
// The one group of each chat — first match wins (see the comment at the top of this file).
const groupCase = sql<string>`(case
  when ${closedHere} then 'resolved'
  when ${customerLast} and (${serviceOpen} or ${waConversations.closedAt} is not null or not ${answered}) then 'pending'
  when not ${answered} and ${waConversations.lastVisitorAt} is not null then 'pending'
  when ${serviceOpen} then 'replied'
  else 'resolved' end)`;
const GROUP_KEYS = ["pending", "replied", "resolved"] as const;
type Group = (typeof GROUP_KEYS)[number];
const GROUPS = Object.fromEntries(GROUP_KEYS.map((g) => [g, sql`(${groupCase} = ${g})`])) as Record<Group, SQL>;
/** Same rule as closedHere, for one loaded row. */
const isClosedHere = (c: { closedAt: Date | null; lastVisitorAt: Date | null }) =>
  Boolean(c.closedAt && (!c.lastVisitorAt || c.lastVisitorAt.getTime() <= c.closedAt.getTime()));

function canReplyUntil(lastVisitorAt: Date | null): Date | null {
  if (!lastVisitorAt) return null;
  const until = new Date(lastVisitorAt.getTime() + WINDOW_MS);
  return until.getTime() > Date.now() ? until : null;
}

const errorMessage = (err: unknown) =>
  err instanceof SalesiqError || err instanceof DoubletickError || err instanceof Error ? err.message : String(err);

// ── Status: which numbers are connected, last refresh, the team, response times ──────────────────
whatsappRouter.get(
  "/status",
  asyncHandler(async (req, res) => {
    const [stats] = (
      await db.execute<{ avg7: number | null; answered7: number; waiting: number }>(sql`
        select
          (select avg(first_response_sec)::int from ${waConversations}
             where first_response_sec is not null and started_at > now() - interval '7 days') as avg7,
          (select count(*)::int from ${waConversations}
             where first_response_sec is not null and started_at > now() - interval '7 days') as answered7,
          (select count(*)::int from ${waConversations} where ${GROUPS.pending}) as waiting
      `)
    ).rows;
    res.json({
      configured: salesiqConfigured() || doubletickConfigured(),
      numbers: (Object.keys(NUMBERS) as Channel[]).map((channel) => ({
        channel,
        number: NUMBERS[channel].number(),
        service: NUMBERS[channel].service,
        configured: NUMBERS[channel].configured(),
      })),
      lastRefresh: whatsappSyncStatus(),
      team: (await whatsappTeam()).map(({ id, name }) => ({ id, name })),
      me: req.user!.id,
      stats: { avgFirstResponseSec7d: stats?.avg7 ?? null, answered7d: stats?.answered7 ?? 0, waitingNow: stats?.waiting ?? 0 },
    });
  }),
);

// ── Inbox ───────────────────────────────────────────────────────────────────────────────────────
const listQuery = z.object({
  group: z.enum(["all", ...GROUP_KEYS]).default("all"),
  q: z.string().trim().max(100).default(""),
  assigned: z.string().trim().max(40).default(""), // "" all | "me" | "none" | user id
  number: z.enum(["", "salesiq", "doubletick"]).default(""), // "" both numbers
  before: z.string().trim().max(80).default(""), // "<ISO time>|<id>" of the last row shown
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

whatsappRouter.get(
  "/conversations",
  asyncHandler(async (req, res) => {
    const p = listQuery.parse(req.query);
    const where: SQL[] = [];
    if (p.q) {
      const like = `%${p.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const digits = p.q.replace(/\D/g, "");
      where.push(
        digits.length >= 3
          ? sql`(${waConversations.visitorName} ilike ${like} or regexp_replace(coalesce(${waConversations.phone}, ''), '\\D', '', 'g') like ${`%${digits}%`})`
          : sql`${waConversations.visitorName} ilike ${like}`,
      );
    }
    if (p.assigned === "me") where.push(eq(waConversations.assignedTo, req.user!.id));
    else if (p.assigned === "none") where.push(sql`${waConversations.assignedTo} is null`);
    else if (p.assigned) {
      if (!z.string().uuid().safeParse(p.assigned).success) throw new HttpError(400, "Unknown person");
      where.push(eq(waConversations.assignedTo, p.assigned));
    }
    if (p.number) where.push(eq(waConversations.channel, p.number));
    // Counts per group for the tabs (same search/assignment/number filter, before the group filter).
    const base = where.length ? and(...where) : undefined;
    const [counts] = (
      await db.execute<Record<string, number>>(sql`
        select count(*)::int as "all",
          count(*) filter (where ${GROUPS.pending})::int as pending,
          count(*) filter (where ${GROUPS.replied})::int as replied,
          count(*) filter (where ${GROUPS.resolved})::int as resolved
        from ${waConversations} ${base ? sql`where ${base}` : sql``}
      `)
    ).rows;
    if (p.group !== "all") where.push(GROUPS[p.group]);
    if (p.before) {
      const [t, id] = p.before.split("|");
      const time = new Date(t ?? "");
      if (Number.isNaN(time.getTime()) || !id) throw new HttpError(400, "Bad page marker");
      where.push(
        sql`(coalesce(${waConversations.lastMessageAt}, ${waConversations.startedAt}, 'epoch') , ${waConversations.id}) < (${time.toISOString()}::timestamptz, ${id})`,
      );
    }
    const sortTime = sql`coalesce(${waConversations.lastMessageAt}, ${waConversations.startedAt}, 'epoch')`;
    const rows = await db
      .select({
        id: waConversations.id,
        channel: waConversations.channel,
        name: waConversations.visitorName,
        phone: waConversations.phone,
        stateKey: sql<string | null>`case when ${closedHere} then 'end' else ${waConversations.stateKey} end`,
        statusLabel: sql<string | null>`case when ${closedHere} then 'Closed' else ${waConversations.statusLabel} end`,
        attender: waConversations.attenderName,
        lastMessageAt: waConversations.lastMessageAt,
        lastMessageText: waConversations.lastMessageText,
        lastMessageFrom: waConversations.lastMessageFrom,
        lastVisitorAt: waConversations.lastVisitorAt,
        waiting: waConversations.waitingCount,
        firstResponseSec: waConversations.firstResponseSec,
        assignedTo: waConversations.assignedTo,
        group: groupCase,
        neverReplied: sql<boolean>`(${waConversations.lastAgentAt} is null)`,
        sortAt: sql<Date>`${sortTime}`,
      })
      .from(waConversations)
      .where(where.length ? and(...where) : undefined)
      .orderBy(desc(sortTime), desc(waConversations.id))
      .limit(p.limit + 1);
    const more = rows.length > p.limit;
    const page = rows.slice(0, p.limit);
    const last = page.at(-1);
    const clientOf = clientStatusFor(page.map((r) => r.phone));
    res.json({
      counts: counts ?? {},
      conversations: page.map(({ sortAt: _s, lastVisitorAt, ...r }) => ({
        ...r,
        number: NUMBERS[channelOf(r.channel)].number(),
        canReplyUntil: canReplyUntil(lastVisitorAt),
        client: clientOf.get(r.phone ?? "") ?? null,
      })),
      next: more && last ? `${new Date(last.sortAt).toISOString()}|${last.id}` : null,
    });
  }),
);

// ── One chat ────────────────────────────────────────────────────────────────────────────────────
const idParam = z.string().regex(/^(\d{6,30}|dt-\d{8,15})$/, "Unknown chat");

async function loadChat(id: string) {
  const [c] = await db.select().from(waConversations).where(eq(waConversations.id, id)).limit(1);
  if (!c) throw new HttpError(404, "Chat not found");
  return c;
}

async function chatPayload(id: string, note?: string) {
  const c = await loadChat(id);
  const channel = channelOf(c.channel);
  // The newest 1,000 messages (far more than any real chat so far), oldest first.
  const messages = (
    await db
      .select({
        id: waMessages.id,
        at: waMessages.sentAt,
        from: waMessages.senderType,
        name: waMessages.senderName,
        kind: waMessages.kind,
        text: waMessages.text,
        file: waMessages.file,
        delivered: sql<boolean>`${waMessages.waMessageId} is not null`,
        isRead: waMessages.isRead,
        delivery: waMessages.delivery,
        errorCode: waMessages.errorCode,
        typedBy: waMessages.sentByName,
      })
      .from(waMessages)
      .where(eq(waMessages.conversationId, id))
      .orderBy(desc(waMessages.timeMs))
      .limit(1000)
  )
    .reverse()
    // A file's own address stays on the server: the page asks for it through /files/:messageId.
    .map((m) => ({ ...m, file: m.file ? { ...m.file, url: undefined } : null }));
  const blocker = await loadContactBlocker().catch(() => null);
  const closed = isClosedHere(c);
  const transfer = await lastTransfer(id);
  return {
    conversation: {
      id: c.id,
      channel,
      number: NUMBERS[channel].number(),
      service: NUMBERS[channel].service,
      name: c.visitorName,
      phone: c.phone,
      email: c.email,
      stateKey: closed ? "end" : c.stateKey,
      statusLabel: closed ? "Closed" : c.statusLabel,
      // Close / Reopen on the dashboard (either number; SalesIQ and DoubleTick themselves are unchanged).
      canClose: !closed,
      closedHere: closed ? { at: c.closedAt, by: c.closedByName } : null,
      attender: c.attenderName,
      department: c.departmentName,
      startedAt: c.startedAt,
      lastVisitorAt: c.lastVisitorAt,
      firstResponseSec: c.firstResponseSec,
      waiting: c.waitingCount,
      assignedTo: c.assignedTo,
      canReplyUntil: canReplyUntil(c.lastVisitorAt),
      // DoubleTick: outside the 24-hour window an approved template can still be sent.
      canSendTemplate: channel === "doubletick" && doubletickConfigured(),
      // SalesIQ turns a chat nobody accepted there in time into a "request" (about 2 minutes after the
      // customer's last message) and then refuses every reply, even inside WhatsApp's 24 hours. The
      // page offers a DoubleTick template instead of a reply box. It reopens if the customer writes.
      salesiqRequest: channel === "salesiq" && c.stateKey === "end" && c.statusLabel === "Converted As Request",
      canStartOnDoubleTick: doubletickConfigured(),
      suppressed: Boolean(blocker?.blocksWhatsApp(c.email, c.phone)),
      client: clientStatusFor([c.phone]).get(c.phone ?? "") ?? null,
      // Transfer to Jay: offered when the CRM is set up; the last transfer of this chat, if any.
      canTransfer: Boolean(env.CRM_SECRET),
      transferred: transfer,
      refreshedAt: c.messagesSyncedAt,
    },
    messages,
    note: note ?? null,
  };
}

whatsappRouter.get(
  "/conversations/:id",
  asyncHandler(async (req, res) => {
    const id = idParam.parse(req.params.id);
    const c = await loadChat(id);
    let note: string | undefined;
    // Opening (or watching) a chat: fetch anything new first, at most every 15 s.
    if (req.query.refresh === "1" && (!c.messagesSyncedAt || Date.now() - c.messagesSyncedAt.getTime() > 15_000)) {
      try {
        await Promise.race([refreshConversation(id), new Promise((r) => setTimeout(r, 8_000))]);
      } catch (err) {
        note = `Couldn't reach ${NUMBERS[channelOf(c.channel)].service} just now — showing the last saved messages.`;
        console.error(`[whatsapp] refresh of chat ${id} failed:`, errorMessage(err));
      }
    }
    res.json(await chatPayload(id, note));
  }),
);

// Each person: at most 20 replies a minute (a stuck key or a double-click loop can't flood a customer).
const replyLimiter = rateLimit({
  windowMs: 60_000,
  limit: 20,
  keyGenerator: (req) => req.user?.id ?? "anon",
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many replies in a minute — wait a moment." },
});

/**
 * The chat, if a free-form message (a reply or a file) can go out now. The stored chat is kept fresh
 * (an open chat refreshes every few seconds), so the message goes out at once. Only when it says the
 * 24 hours are up is SalesIQ / DoubleTick asked first: the customer may have written a moment ago.
 * (Refreshing before every reply made each send wait for it.)
 */
async function chatOpenForReply(id: string) {
  let c = await loadChat(id);
  if (!canReplyUntil(c.lastVisitorAt)) {
    try {
      await refreshConversation(id);
    } catch (err) {
      throw new HttpError(UPSTREAM, `Couldn't reach ${NUMBERS[channelOf(c.channel)].service}: ${errorMessage(err)}`);
    }
    c = await loadChat(id);
    if (!canReplyUntil(c.lastVisitorAt)) {
      throw new HttpError(409, "WhatsApp only allows a reply within 24 hours of the customer's last message.");
    }
  }
  return c;
}

async function myName(userId: string, fallback: string) {
  const [me] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId)).limit(1);
  return me?.name ?? fallback;
}

whatsappRouter.post(
  "/conversations/:id/reply",
  replyLimiter,
  asyncHandler(async (req, res) => {
    const id = idParam.parse(req.params.id);
    const { text } = z
      .object({ text: z.string().trim().min(1, "Type a message first").max(MAX_TEXT, `At most ${MAX_TEXT} characters`) })
      .parse(req.body);
    const c = await chatOpenForReply(id);
    const service = NUMBERS[channelOf(c.channel)].service;
    const userName = await myName(req.user!.id, req.user!.name);
    let messageId: string | null = null;
    try {
      if (channelOf(c.channel) === "doubletick") {
        // Through DoubleTick, from the DoubleTick number — the number this chat is on.
        const to = digitsOf(c.phone);
        if (to.length < 8) throw new Error("This chat has no customer number");
        messageId = `dt-${await sendText(to, text)}`;
      } else {
        // Without joining, a reply to a chat that is another agent's stays inside SalesIQ.
        await joinConversation(id);
        await sendOperatorMessage(id, text);
      }
    } catch (err) {
      const msg = errorMessage(err);
      await db.insert(waSends).values({ conversationId: id, text, userId: req.user!.id, userName, status: "FAILED", error: msg.slice(0, 500) });
      if (channelOf(c.channel) === "salesiq" && /already ended/i.test(msg)) {
        throw new HttpError(
          409,
          `SalesIQ has ended this chat${c.statusLabel ? ` (${c.statusLabel})` : ""}, so it no longer takes replies from here. To reach the customer, start a chat from the DoubleTick number with a template.`,
        );
      }
      throw new HttpError(UPSTREAM, `${service} didn't take the reply: ${msg}`);
    }
    await db.insert(waSends).values({ conversationId: id, text, userId: req.user!.id, userName, status: "SENT", messageId });
    // SalesIQ gives no message id: the page shows the reply as sending until the refresh brings it.
    if (messageId) await storeSentNow(id, messageId, text, req.user!.id, userName);
    await clearClosed(id);
    refreshSoon(id);
    res.json(await chatPayload(id));
  }),
);

// ── Sending a file (attach button): within the 24-hour window, like a reply ─────────────────────
// Kept in memory only for the send (never written to disk), and checked by its contents
// (whatsapp/outgoingFile.ts). DoubleTick: uploaded to DoubleTick's own storage, then sent from there.
// SalesIQ: shared in the chat, which SalesIQ passes on to WhatsApp.
const MAX_CAPTION = 1000; // WhatsApp shows at most 1,024 characters under a file
const fileUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 2, fieldSize: 8 * 1024 } }).single("file");
function receiveFile(req: Request, res: ExpressResponse, next: NextFunction) {
  fileUpload(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") return next(new HttpError(413, "WhatsApp takes files up to 16 MB."));
    next(new HttpError(400, "Couldn't read that file. Pick it again."));
  });
}

whatsappRouter.post(
  "/conversations/:id/file",
  replyLimiter,
  receiveFile,
  asyncHandler(async (req, res) => {
    const id = idParam.parse(req.params.id);
    if (!req.file) throw new HttpError(400, "Pick a file first");
    const caption = z
      .string()
      .trim()
      .max(MAX_CAPTION, `A message with a file can be at most ${MAX_CAPTION} characters`)
      .parse(typeof req.body?.caption === "string" ? req.body.caption : "");
    const checked = checkOutgoingFile(req.file.originalname, req.file.buffer);
    if ("error" in checked) throw new HttpError(400, checked.error);

    const c = await chatOpenForReply(id);
    const channel = channelOf(c.channel);
    const service = NUMBERS[channel].service;
    const userName = await myName(req.user!.id, req.user!.name);
    const record = `📎 ${checked.name}${caption ? ` — ${caption}` : ""}`;
    let messageId: string | null = null;
    let mediaUrl: string | null = null;
    try {
      if (channel === "doubletick") {
        const to = digitsOf(c.phone);
        if (to.length < 8) throw new Error("This chat has no customer number");
        mediaUrl = await uploadMedia(req.file.buffer, checked.name, checked.mime);
        messageId = `dt-${await sendMedia(to, checked.kind, mediaUrl, { caption: caption || undefined, fileName: checked.name })}`;
      } else {
        await joinConversation(id);
        await sendOperatorFile(id, req.file.buffer, checked.name, checked.mime, caption || undefined);
      }
    } catch (err) {
      const msg = errorMessage(err);
      await db.insert(waSends).values({ conversationId: id, text: record, kind: "file", userId: req.user!.id, userName, status: "FAILED", error: msg.slice(0, 500) });
      if (channel === "salesiq" && /already ended/i.test(msg)) {
        throw new HttpError(409, `SalesIQ has ended this chat${c.statusLabel ? ` (${c.statusLabel})` : ""}, so it no longer takes files from here.`);
      }
      throw new HttpError(UPSTREAM, `${service} didn't take the file: ${msg}`);
    }
    await db.insert(waSends).values({ conversationId: id, text: record, kind: "file", userId: req.user!.id, userName, status: "SENT", messageId });
    if (messageId) {
      await storeSentNow(id, messageId, caption || null, req.user!.id, userName, {
        name: checked.name,
        type: checked.mime,
        size: checked.size,
        url: mediaUrl,
        media: checked.kind,
      });
    }
    await clearClosed(id);
    refreshSoon(id);
    res.json(await chatPayload(id));
  }),
);

whatsappRouter.post(
  "/conversations/:id/assign",
  asyncHandler(async (req, res) => {
    const id = idParam.parse(req.params.id);
    const { userId } = z.object({ userId: z.string().uuid().nullable() }).parse(req.body);
    if (userId && !(await whatsappTeam()).some((t) => t.id === userId)) throw new HttpError(400, "Only Jay or Pari can be assigned");
    await loadChat(id);
    await db
      .update(waConversations)
      .set({ assignedTo: userId, assignedAt: userId ? new Date() : null, updatedAt: new Date() })
      .where(eq(waConversations.id, id));
    res.json({ ok: true });
  }),
);

/** A dashboard close ends when we write again (reply or template) — the chat is active once more. */
async function clearClosed(id: string) {
  await db
    .update(waConversations)
    .set({ closedAt: null, closedBy: null, closedByName: null, updatedAt: new Date() })
    .where(and(eq(waConversations.id, id), sql`${waConversations.closedAt} is not null`));
}

// Close / Reopen a chat on the dashboard only (either number). Nothing is changed in SalesIQ or
// DoubleTick (DoubleTick's public API has no call to mark a chat done). A closed chat is in Resolved
// until the customer writes again; then it is back in Pending (our reply is pending).
whatsappRouter.post(
  "/conversations/:id/close",
  asyncHandler(async (req, res) => {
    const id = idParam.parse(req.params.id);
    await loadChat(id);
    const userName = await myName(req.user!.id, req.user!.name);
    await db
      .update(waConversations)
      .set({ closedAt: new Date(), closedBy: req.user!.id, closedByName: userName, updatedAt: new Date() })
      .where(eq(waConversations.id, id));
    res.json(await chatPayload(id));
  }),
);

whatsappRouter.post(
  "/conversations/:id/reopen",
  asyncHandler(async (req, res) => {
    const id = idParam.parse(req.params.id);
    await loadChat(id);
    await clearClosed(id);
    res.json(await chatPayload(id));
  }),
);

// ── Templates (DoubleTick number): start a chat, or write after the 24-hour window ─────────────
whatsappRouter.get(
  "/templates",
  asyncHandler(async (_req, res) => {
    if (!doubletickConfigured()) {
      res.json({ templates: [], number: NUMBERS.doubletick.number() });
      return;
    }
    try {
      res.json({ templates: await sendableTemplates(), number: NUMBERS.doubletick.number() });
    } catch (err) {
      throw new HttpError(UPSTREAM, `Couldn't load the templates from DoubleTick: ${errorMessage(err)}`);
    }
  }),
);

/** Indian mobile without a country code gets +91; anything else must be in international form. */
// ── Transfer to Jay ─────────────────────────────────────────────────────────────────────────────
// Someone on WhatsApp is interested in the equity baskets: the chat becomes a CRM lead of Jay (the
// dashboard's admin), source "Transferred from WhatsApp", with the business number, who transferred
// it, the customer's recent messages and their client status in its journey. If the CRM already has a
// lead with that mobile or e-mail, the chat is added to that lead's journey and it keeps its owner.
// The CRM engine takes it on 127.0.0.1 only, with its secret and no signed-in user (services/crm/
// backend/whatsapp_transfer.py). Each transfer is in audit_logs (whatsapp.transfer_to_jay, chat id
// and lead id only), which is also how the chat shows it was transferred.
const TRANSFER_ACTION = "whatsapp.transfer_to_jay";
const transferBody = z.object({ note: z.string().trim().max(1000).default("") });

async function lastTransfer(id: string) {
  const [t] = await db
    .select({ at: auditLogs.createdAt, details: auditLogs.details, by: users.name })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.userId))
    .where(and(eq(auditLogs.action, TRANSFER_ACTION), eq(auditLogs.entityType, "wa_conversation"), eq(auditLogs.entityId, id)))
    .orderBy(desc(auditLogs.createdAt))
    .limit(1);
  if (!t) return null;
  const d = (t.details ?? {}) as { leadId?: number; created?: boolean; handledBy?: string | null };
  return { at: t.at, by: t.by, leadId: d.leadId ?? null, created: Boolean(d.created), handledBy: d.handledBy ?? null };
}

/** "+917862966004" -> "+91 78629 66004". */
function prettyNumber(n: string): string {
  const d = n.replace(/\D/g, "");
  return d.length === 12 && d.startsWith("91") ? `+91 ${d.slice(2, 7)} ${d.slice(7)}` : n;
}

function statusLine(s: ClientStatus | null | undefined): string {
  if (!s) return "";
  const names = (st: string) => s.baskets.filter((b) => b.state === st).map((b) => b.basket).join(", ");
  if (s.kind === "active") return `active in ${names("active")}`;
  if (s.kind === "past") return `past client (${names("past")}), last active ${s.baskets.find((b) => b.state === "past")?.until ?? "unknown"}`;
  if (s.kind === "requested") return `requested access (${names("requested")}), never subscribed`;
  return "not in the client file";
}

type CrmReply = { status: number; body: { detail?: string; created?: boolean; client_id?: number; handled_by?: string | null } };
function postToCrm(path: string, payload: unknown): Promise<CrmReply> {
  const body = JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: env.CRM_API_PORT,
        method: "POST",
        path,
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), "X-Internal-Secret": env.CRM_SECRET },
        timeout: 20_000,
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (raw += c.length + raw.length > 100_000 ? "" : c));
        res.on("end", () => {
          let parsed = {};
          try {
            parsed = JSON.parse(raw || "{}");
          } catch {
            /* not JSON */
          }
          resolve({ status: res.statusCode ?? 502, body: parsed });
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("CRM: timeout")));
    req.on("error", reject);
    req.end(body);
  });
}

whatsappRouter.post(
  "/conversations/:id/transfer-to-jay",
  replyLimiter,
  asyncHandler(async (req, res) => {
    const id = idParam.parse(req.params.id);
    const { note } = transferBody.parse(req.body ?? {});
    if (!env.CRM_SECRET) throw new HttpError(503, "The CRM isn't set up on this server");
    const c = await loadChat(id);
    if (!c.phone || c.phone.replace(/\D/g, "").length < 10) throw new HttpError(400, "This chat has no mobile number to make a lead of");
    const channel = channelOf(c.channel);
    const recent = (
      await db
        .select({ text: waMessages.text })
        .from(waMessages)
        .where(and(eq(waMessages.conversationId, id), eq(waMessages.senderType, "visitor"), eq(waMessages.kind, "text")))
        .orderBy(desc(waMessages.timeMs))
        .limit(5)
    )
      .map((m) => (m.text ?? "").trim())
      .filter(Boolean)
      .reverse();
    const [me] = await db.select({ name: users.name }).from(users).where(eq(users.id, req.user!.id)).limit(1);
    try {
      await syncCrmTeam(); // Jay must be on the CRM's team list before a lead can be his
    } catch {
      throw new HttpError(503, "The CRM is starting up or unavailable — try again in a minute.");
    }
    const number = NUMBERS[channel].number();
    const r = await postToCrm("/api/internal/whatsapp-transfer", {
      owner_email: env.ADMIN_EMAIL,
      name: c.visitorName,
      phone: c.phone,
      email: c.email,
      business_number: number ? `${prettyNumber(number)} · ${NUMBERS[channel].service}` : NUMBERS[channel].service,
      transferred_by: me?.name ?? req.user!.name,
      note: note || null,
      client_status: statusLine(clientStatusFor([c.phone]).get(c.phone)) || null,
      recent_messages: recent,
    }).catch((): CrmReply => ({ status: 503, body: { detail: "The CRM is starting up or unavailable — try again in a minute." } }));
    if (r.status !== 200 || !r.body.client_id) {
      throw new HttpError(r.status === 409 || r.status === 400 ? r.status : UPSTREAM, r.body.detail || "The CRM didn't take the lead");
    }
    await db.insert(auditLogs).values({
      userId: req.user!.id,
      action: TRANSFER_ACTION,
      entityType: "wa_conversation",
      entityId: id,
      details: { leadId: r.body.client_id, created: Boolean(r.body.created), handledBy: r.body.handled_by ?? null },
    });
    const done = r.body.created
      ? "Transferred: it's now Jay's lead in the CRM."
      : `The CRM already has this person as ${r.body.handled_by ? `${r.body.handled_by}'s` : "a"} lead: the chat was added to that lead's journey.`;
    res.json(await chatPayload(id, done));
  }),
);

function customerDigits(raw: string): string {
  let d = digitsOf(raw);
  if (d.length === 10) d = `91${d}`;
  if (d.length === 12 && d.startsWith("0")) d = d.slice(1);
  if (d.length < 11 || d.length > 15) throw new HttpError(400, "Enter a full mobile number, e.g. 98765 43210 or +44 7700 900123");
  if (d === digitsOf(env.DOUBLETICK_WABA_NUMBER) || d === digitsOf(env.SALESIQ_WHATSAPP_NUMBER)) throw new HttpError(400, "That is one of our own business numbers");
  return d;
}

// WhatsApp rejects template values with new lines, tabs or more than 4 spaces in a row.
const templateValue = z
  .string()
  .transform((v) => v.replace(/[\r\n\t]+/g, " ").replace(/ {4,}/g, "   ").trim())
  .pipe(z.string().min(1, "Fill in every value").max(300, "A value can be at most 300 characters"));

const templateBody = z.object({ template: z.string().trim().min(1).max(200), values: z.array(templateValue).max(20) });

// Each person: at most 10 templates a minute and 100 a day (these go to customers who didn't write first).
const templateMinute = rateLimit({
  windowMs: 60_000,
  limit: 10,
  keyGenerator: (req) => req.user?.id ?? "anon",
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many templates in a minute — wait a moment." },
});
const templateDay = rateLimit({
  windowMs: 24 * 3600_000,
  limit: 100,
  keyGenerator: (req) => req.user?.id ?? "anon",
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "That's 100 templates today — the daily limit for one person." },
});

async function sendTemplateTo(customer: string, body: z.infer<typeof templateBody>, userId: string, userFallback: string): Promise<string> {
  if (!doubletickConfigured()) throw new HttpError(UPSTREAM, "DoubleTick isn't connected on this server");
  let templates: Template[];
  try {
    templates = await sendableTemplates();
  } catch (err) {
    throw new HttpError(UPSTREAM, `Couldn't load the templates from DoubleTick: ${errorMessage(err)}`);
  }
  const t = templates.find((x) => x.name === body.template);
  if (!t) throw new HttpError(400, "That template isn't an approved utility template on the DoubleTick number");
  if (body.values.length !== t.variables.length) throw new HttpError(400, `This template needs ${t.variables.length} value(s)`);
  const blocker = await loadContactBlocker();
  if (blocker.blocksWhatsApp(null, `+${customer}`)) {
    throw new HttpError(409, "This number is on the suppression list (no WhatsApp), so nothing can be sent to it.");
  }
  const id = await ensureDtChat(customer);
  const userName = await myName(userId, userFallback);
  const preview = t.variables.reduce((txt, v, i) => txt.replaceAll(`{{${v}}}`, body.values[i]!), t.text);
  let remote: string;
  try {
    remote = await sendTemplate(customer, t, body.values);
  } catch (err) {
    const msg = errorMessage(err);
    await db.insert(waSends).values({ conversationId: id, text: preview, kind: "template", templateName: t.name, userId, userName, status: "FAILED", error: msg.slice(0, 500) });
    throw new HttpError(UPSTREAM, `DoubleTick didn't take the template: ${msg}`);
  }
  await db.insert(waSends).values({ conversationId: id, text: preview, kind: "template", templateName: t.name, userId, userName, status: "SENT", messageId: `dt-${remote}` });
  await storeSentNow(id, `dt-${remote}`, preview, userId, userName);
  await clearClosed(id);
  refreshSoon(id);
  return id;
}

/** "New chat": an approved template to any number, from the DoubleTick number. */
whatsappRouter.post(
  "/new-chat",
  templateMinute,
  templateDay,
  asyncHandler(async (req, res) => {
    const body = templateBody.extend({ phone: z.string().trim().min(8).max(25) }).parse(req.body);
    const id = await sendTemplateTo(customerDigits(body.phone), body, req.user!.id, req.user!.name);
    res.json(await chatPayload(id));
  }),
);

/** A template inside an existing DoubleTick chat (e.g. after the 24-hour window has closed). */
whatsappRouter.post(
  "/conversations/:id/template",
  templateMinute,
  templateDay,
  asyncHandler(async (req, res) => {
    const id = idParam.parse(req.params.id);
    if (!isDtId(id)) throw new HttpError(400, "Templates can only be sent on the DoubleTick number");
    const c = await loadChat(id);
    const body = templateBody.parse(req.body);
    const customer = digitsOf(c.phone);
    if (dtId(customer) !== id) throw new HttpError(400, "This chat has no customer number");
    await sendTemplateTo(customer, body, req.user!.id, req.user!.name);
    res.json(await chatPayload(id));
  }),
);

/** Before "New chat": the chats this number already has, on either business number. */
whatsappRouter.get(
  "/lookup",
  asyncHandler(async (req, res) => {
    const d = customerDigits(z.string().trim().max(25).parse(req.query.phone ?? ""));
    const rows = await db
      .select({ id: waConversations.id, channel: waConversations.channel, name: waConversations.visitorName, lastMessageAt: waConversations.lastMessageAt })
      .from(waConversations)
      .where(sql`regexp_replace(coalesce(${waConversations.phone}, ''), '\\D', '', 'g') = ${d}`)
      .orderBy(desc(waConversations.lastMessageAt))
      .limit(10);
    const blocker = await loadContactBlocker().catch(() => null);
    res.json({ phone: `+${d}`, chats: rows, suppressed: Boolean(blocker?.blocksWhatsApp(null, `+${d}`)) });
  }),
);

// ── Attachments (photos, voice notes, videos, files the customer sent) ───────────────────────────
// Nothing is stored: each file is fetched from SalesIQ / DoubleTick when it's opened, and passed on.
const SAFE_INLINE = /^(image\/(png|jpe?g|gif|webp)|application\/pdf|audio\/(ogg|mpeg|mp4|aac|amr|webm)(;.*)?|video\/(mp4|3gpp|webm|quicktime))$/i;

async function pipe(r: globalThis.Response, res: ExpressResponse) {
  const reader = r.body!.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!res.write(value)) await new Promise((ok) => res.once("drain", ok));
  }
  res.end();
}

whatsappRouter.get(
  "/conversations/:id/files/:messageId",
  asyncHandler(async (req, res) => {
    const id = idParam.parse(req.params.id);
    const messageId = z.string().min(1).max(80).parse(req.params.messageId);
    // Only a file that is really in this chat: nothing else can be fetched through here.
    const [m] = await db
      .select({ file: waMessages.file })
      .from(waMessages)
      .where(and(eq(waMessages.id, messageId), eq(waMessages.conversationId, id), eq(waMessages.kind, "file")))
      .limit(1);
    const f = (m?.file ?? null) as { attachmentId?: string; url?: string; type?: string; name?: string } | null;
    if (!f) throw new HttpError(404, "File not found");
    let r: globalThis.Response;
    if (isDtId(id)) {
      if (!isDoubletickFileUrl(f.url)) throw new HttpError(404, "File not found");
      const range = typeof req.headers.range === "string" && /^bytes=\d*-\d*$/.test(req.headers.range) ? req.headers.range : undefined;
      r = await fetchFile(f.url!, range);
    } else {
      if (!f.attachmentId || !/^\d{1,30}$/.test(f.attachmentId)) throw new HttpError(404, "File not found");
      r = await fetchAttachment(id, f.attachmentId);
    }
    if (!(r.ok || r.status === 206) || !r.body) throw new HttpError(UPSTREAM, "The file is no longer available");
    const type = String(f.type ?? "");
    const name = String(f.name ?? "file").replace(/[^\w.\- ]+/g, "_").slice(0, 120);
    const inline = SAFE_INLINE.test(type);
    res.status(r.status === 206 ? 206 : 200);
    res.setHeader("Content-Type", inline ? type : "application/octet-stream");
    res.setHeader("Content-Disposition", `${inline ? "inline" : "attachment"}; filename="${name}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self'; media-src 'self'");
    res.setHeader("Cache-Control", "private, max-age=3600");
    for (const h of ["content-length", "content-range", "accept-ranges"]) {
      const v = r.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    await pipe(r, res);
  }),
);
