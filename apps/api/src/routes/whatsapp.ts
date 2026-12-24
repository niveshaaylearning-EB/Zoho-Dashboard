import { Router } from "express";
import rateLimit from "express-rate-limit";
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db, users, waConversations, waMessages, waSends } from "@crm/db";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { whatsappTeam } from "../config/whatsappAccess.js";
import { fetchAttachment, joinConversation, salesiqConfigured, SalesiqError, sendOperatorMessage } from "../integrations/salesiq/client.js";
import { fetchMessages, refreshConversation } from "../whatsapp/sync.js";
import { whatsappSyncStatus } from "../whatsapp/scheduler.js";

/**
 * The WhatsApp section's API: the WhatsApp chats of the business number connected in Zoho SalesIQ
 * (data in wa_* tables, refreshed by whatsapp/sync.ts). Mounted behind requireAuth +
 * requireWhatsappUser (config/whatsappAccess.ts): two people only, 404 for everyone else.
 *
 * Inbox groups (each chat is in exactly one):
 *   new        — open, and no agent has replied yet
 *   unanswered — open, the customer wrote last after an agent had replied; or closed without any
 *                agent reply on WhatsApp (missed, "Converted As Request", …)
 *   pending    — open, an agent replied last (waiting for the customer)
 *   resolved   — closed after an agent replied (a closing "thank you" from the customer included)
 */
export const whatsappRouter = Router();

const WINDOW_MS = 24 * 3600_000; // WhatsApp: free-form replies only within 24 h of the customer's last message
const MAX_TEXT = 4000;

const open = sql`coalesce(${waConversations.stateKey}, '') <> 'end'`;
const answered = sql`(${waConversations.lastAgentAt} is not null)`;
const GROUPS: Record<string, SQL> = {
  new: sql`(${open} and not ${answered})`,
  unanswered: sql`((${open} and ${answered} and ${waConversations.lastMessageFrom} = 'visitor') or (not ${open} and not ${answered} and ${waConversations.lastVisitorAt} is not null))`,
  pending: sql`(${open} and ${answered} and coalesce(${waConversations.lastMessageFrom}, '') <> 'visitor')`,
  resolved: sql`(not ${open} and (${answered} or ${waConversations.lastVisitorAt} is null))`,
};
type Group = keyof typeof GROUPS;
const groupCase = sql<string>`case
  when ${GROUPS.new} then 'new' when ${GROUPS.unanswered} then 'unanswered'
  when ${GROUPS.pending} then 'pending' else 'resolved' end`;

function canReplyUntil(lastVisitorAt: Date | null): Date | null {
  if (!lastVisitorAt) return null;
  const until = new Date(lastVisitorAt.getTime() + WINDOW_MS);
  return until.getTime() > Date.now() ? until : null;
}

// ── Status: is SalesIQ connected, last refresh, the team (for "assign to"), response times ───────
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
          (select count(*)::int from ${waConversations} where ${GROUPS.new} or ${GROUPS.unanswered}) as waiting
      `)
    ).rows;
    res.json({
      configured: salesiqConfigured(),
      lastRefresh: whatsappSyncStatus(),
      team: (await whatsappTeam()).map(({ id, name }) => ({ id, name })),
      me: req.user!.id,
      stats: { avgFirstResponseSec7d: stats?.avg7 ?? null, answered7d: stats?.answered7 ?? 0, waitingNow: stats?.waiting ?? 0 },
    });
  }),
);

// ── Inbox ───────────────────────────────────────────────────────────────────────────────────────
const listQuery = z.object({
  group: z.enum(["all", "new", "unanswered", "pending", "resolved"]).default("all"),
  q: z.string().trim().max(100).default(""),
  assigned: z.string().trim().max(40).default(""), // "" all | "me" | "none" | user id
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
    // Counts per group for the tabs (same search/assignment filter, before the group filter).
    const base = where.length ? and(...where) : undefined;
    const [counts] = (
      await db.execute<Record<string, number>>(sql`
        select count(*)::int as "all",
          count(*) filter (where ${GROUPS.new})::int as "new",
          count(*) filter (where ${GROUPS.unanswered})::int as unanswered,
          count(*) filter (where ${GROUPS.pending})::int as pending,
          count(*) filter (where ${GROUPS.resolved})::int as resolved
        from ${waConversations} ${base ? sql`where ${base}` : sql``}
      `)
    ).rows;
    if (p.group !== "all") where.push(GROUPS[p.group as Group]!);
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
        name: waConversations.visitorName,
        phone: waConversations.phone,
        stateKey: waConversations.stateKey,
        statusLabel: waConversations.statusLabel,
        attender: waConversations.attenderName,
        lastMessageAt: waConversations.lastMessageAt,
        lastMessageText: waConversations.lastMessageText,
        lastMessageFrom: waConversations.lastMessageFrom,
        lastVisitorAt: waConversations.lastVisitorAt,
        waiting: waConversations.waitingCount,
        firstResponseSec: waConversations.firstResponseSec,
        assignedTo: waConversations.assignedTo,
        group: groupCase,
        sortAt: sql<Date>`${sortTime}`,
      })
      .from(waConversations)
      .where(where.length ? and(...where) : undefined)
      .orderBy(desc(sortTime), desc(waConversations.id))
      .limit(p.limit + 1);
    const more = rows.length > p.limit;
    const page = rows.slice(0, p.limit);
    const last = page.at(-1);
    res.json({
      counts: counts ?? {},
      conversations: page.map(({ sortAt: _s, lastVisitorAt, ...r }) => ({ ...r, canReplyUntil: canReplyUntil(lastVisitorAt) })),
      next: more && last ? `${new Date(last.sortAt).toISOString()}|${last.id}` : null,
    });
  }),
);

// ── One chat ────────────────────────────────────────────────────────────────────────────────────
const idParam = z.string().regex(/^\d{6,30}$/, "Unknown chat");

async function loadChat(id: string) {
  const [c] = await db.select().from(waConversations).where(eq(waConversations.id, id)).limit(1);
  if (!c) throw new HttpError(404, "Chat not found");
  return c;
}

async function chatPayload(id: string, note?: string) {
  const c = await loadChat(id);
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
        typedBy: waMessages.sentByName,
      })
      .from(waMessages)
      .where(eq(waMessages.conversationId, id))
      .orderBy(desc(waMessages.timeMs))
      .limit(1000)
  ).reverse();
  return {
    conversation: {
      id: c.id,
      name: c.visitorName,
      phone: c.phone,
      email: c.email,
      stateKey: c.stateKey,
      statusLabel: c.statusLabel,
      attender: c.attenderName,
      department: c.departmentName,
      startedAt: c.startedAt,
      lastVisitorAt: c.lastVisitorAt,
      firstResponseSec: c.firstResponseSec,
      waiting: c.waitingCount,
      assignedTo: c.assignedTo,
      canReplyUntil: canReplyUntil(c.lastVisitorAt),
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
    // Opening (or watching) a chat: fetch anything new from SalesIQ first, at most every 15 s.
    if (req.query.refresh === "1" && (!c.messagesSyncedAt || Date.now() - c.messagesSyncedAt.getTime() > 15_000)) {
      try {
        await Promise.race([refreshConversation(id), new Promise((r) => setTimeout(r, 8_000))]);
      } catch (err) {
        note = "Couldn't reach SalesIQ just now — showing the last saved messages.";
        console.error(`[whatsapp] refresh of chat ${id} failed:`, err instanceof Error ? err.message : err);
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

whatsappRouter.post(
  "/conversations/:id/reply",
  replyLimiter,
  asyncHandler(async (req, res) => {
    const id = idParam.parse(req.params.id);
    const { text } = z
      .object({ text: z.string().trim().min(1, "Type a message first").max(MAX_TEXT, `At most ${MAX_TEXT} characters`) })
      .parse(req.body);
    // Latest state first, so the 24-hour check uses the customer's real last message.
    try {
      await refreshConversation(id);
    } catch (err) {
      throw new HttpError(502, `Couldn't reach SalesIQ: ${err instanceof Error ? err.message : err}`);
    }
    const c = await loadChat(id);
    if (!canReplyUntil(c.lastVisitorAt)) {
      throw new HttpError(409, "WhatsApp only allows a reply within 24 hours of the customer's last message.");
    }
    const [me] = await db.select({ name: users.name }).from(users).where(eq(users.id, req.user!.id)).limit(1);
    const userName = me?.name ?? req.user!.name;
    try {
      // Without joining, a reply to a chat that is another agent's stays inside SalesIQ.
      await joinConversation(id);
      await sendOperatorMessage(id, text);
    } catch (err) {
      const msg = err instanceof SalesiqError ? err.message : err instanceof Error ? err.message : String(err);
      await db.insert(waSends).values({ conversationId: id, text, userId: req.user!.id, userName, status: "FAILED", error: msg.slice(0, 500) });
      throw new HttpError(502, `SalesIQ didn't take the reply: ${msg}`);
    }
    await db.insert(waSends).values({ conversationId: id, text, userId: req.user!.id, userName, status: "SENT" });
    // Pick the new message up (and who typed it); SalesIQ usually has it within a second or two.
    await new Promise((r) => setTimeout(r, 1500));
    await fetchMessages(id).catch(() => undefined);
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

// ── Attachments (images, files the customer sent) ───────────────────────────────────────────────
const SAFE_INLINE = /^(image\/(png|jpe?g|gif|webp)|application\/pdf|audio\/(ogg|mpeg|mp4|aac)|video\/mp4)$/i;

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
    const attachmentId = (m?.file as { attachmentId?: string } | null)?.attachmentId;
    if (!attachmentId || !/^\d{1,30}$/.test(attachmentId)) throw new HttpError(404, "File not found");
    const r = await fetchAttachment(id, attachmentId);
    if (!r.ok || !r.body) throw new HttpError(502, "SalesIQ didn't return the file");
    const type = String((m!.file as { type?: string }).type ?? "");
    const name = String((m!.file as { name?: string }).name ?? "file").replace(/[^\w.\- ]+/g, "_").slice(0, 120);
    const inline = SAFE_INLINE.test(type);
    res.setHeader("Content-Type", inline ? type : "application/octet-stream");
    res.setHeader("Content-Disposition", `${inline ? "inline" : "attachment"}; filename="${name}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self'; media-src 'self'");
    res.setHeader("Cache-Control", "private, max-age=3600");
    const len = r.headers.get("content-length");
    if (len) res.setHeader("Content-Length", len);
    const reader = r.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(value)) await new Promise((ok) => res.once("drain", ok));
    }
    res.end();
  }),
);

