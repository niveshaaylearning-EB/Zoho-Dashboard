import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db, waConversations, waMessages, waSends } from "@crm/db";
import { env } from "../config/env.js";
import { chatMessages, digitsOf, listChats, ourNumber, type DtChat, type DtMessage, type DtTemplateMessage } from "../integrations/doubletick/client.js";
import { recompute } from "./sync.js";

/**
 * The DoubleTick number's chats in wa_conversations / wa_messages (channel "doubletick"), the same
 * tables and inbox as the SalesIQ number. A chat is kept when the customer has written at least once
 * (or someone started it from the dashboard) — chats that only ever received automated messages
 * (login codes, daily updates) stay out of the inbox.
 *
 * Messages other systems send through the same DoubleTick key (login codes, portfolio updates) are
 * stored as kind "auto": shown in the chat, but they never count as an agent's reply. Login-code text
 * is replaced before it is stored, so no code ever reaches the dashboard's database.
 */

export const DT_PREFIX = "dt-";
export const isDtId = (id: string) => id.startsWith(DT_PREFIX);
export const dtId = (customerDigits: string) => `${DT_PREFIX}${customerDigits}`;
const customerOf = (id: string) => id.slice(DT_PREFIX.length);

const at = (n: number | null | undefined) => (n && Number.isFinite(n) && n > 0 ? new Date(n) : null);

export function chatFields(c: DtChat) {
  const phoneDigits = digitsOf(c.phoneNumber);
  const name = c.name && digitsOf(c.name) !== phoneDigits ? c.name.trim() : null;
  return {
    channel: "doubletick",
    visitorName: name,
    phone: phoneDigits ? `+${phoneDigits}` : null,
    stateKey: c.isDone ? "end" : "open",
    statusKey: c.isDone ? "done" : "open",
    statusLabel: c.isDone ? "Done" : "Open",
    attenderName: c.assignedUserName || null,
    startedAt: c.dateCreated ? new Date(c.dateCreated) : null,
    // Any change on DoubleTick's side (new message, delivery ticks, assignment, done) moves this.
    remoteModifiedMs: Math.max(c.chatUpdatedTime ?? 0, c.lastMessageTime ?? 0) || null,
  };
}

// ── Messages ─────────────────────────────────────────────────────────────────────────────────────
const LOGIN_CODE_TEXT = "🔒 Login code (hidden)";

function templateText(t: DtTemplateMessage | undefined): { text: string; loginCode: boolean } {
  const parts = [t?.header, t?.body, t?.footer].flatMap((p) => (p?.data ?? []).filter((d) => d.type === "text" && d.text).map((d) => d.text!.trim()));
  const loginCode =
    (t?.button?.data ?? []).some((b) => b.type === "OTP" || b.otp || b.otp_type || /otp/i.test(b.url ?? "")) ||
    /verification code|one[- ]time (pass)?code|\bOTP\b/i.test(parts.join(" "));
  return { text: parts.join("\n\n"), loginCode };
}

const FILE_TYPES = new Set(["image", "video", "audio", "document", "sticker"]);

export function messageRow(conversationId: string, m: DtMessage, ours: Map<string, { userId: string; userName: string }>) {
  const id = `${DT_PREFIX}${m.id}`;
  const t = m.messageTime && m.messageTime > 0 ? m.messageTime : Date.now();
  const origin = m.messageOriginType;
  const senderType = origin === "CUSTOMER" ? "visitor" : origin === "USER" ? "operator" : "system";
  const type = m.message?.messageType ?? "";
  const mine = ours.get(id);
  // Sent through the API key but not from this dashboard: another system's automated message.
  const automated = senderType === "operator" && /public api/i.test(m.senderId ?? "") && !mine;

  let kind = "text";
  let text: string | null = null;
  let file: Record<string, unknown> | null = null;
  if (FILE_TYPES.has(type)) {
    kind = "file";
    const f = m.message!;
    file = {
      name: f.fileName ?? null,
      type: f.fileType ?? (type === "sticker" ? "image/webp" : null),
      size: Number(f.size) || null,
      width: Number(f.width) || null,
      height: Number(f.height) || null,
      duration: Number(f.duration) || null,
      url: f.fileUrl ?? null,
      media: type,
    };
    const caption = f.caption ?? f.text;
    text = caption && caption !== f.fileName ? caption.trim() || null : null;
  } else if (type === "template") {
    const tt = templateText(m.message?.templateMessage);
    text = tt.loginCode ? LOGIN_CODE_TEXT : tt.text || "Template message";
    kind = automated || tt.loginCode ? "auto" : "text";
  } else if (type === "system" || senderType === "system") {
    kind = "info";
    text = m.message?.text?.trim() || null;
  } else if (type === "unsupported") {
    kind = "other";
    text = "A message type WhatsApp couldn't pass on (e.g. a poll or a view-once photo)";
  } else {
    text = m.message?.text?.trim() || (type ? `[${type}]` : null);
    if (automated) kind = "auto";
  }

  const outgoing = senderType === "operator";
  const failed = outgoing && (m.erroredCount ?? 0) > 0;
  const delivery = !outgoing
    ? null
    : failed
      ? "failed"
      : (m.readCount ?? 0) > 0
        ? "read"
        : (m.deliveryCount ?? 0) > 0
          ? "delivered"
          : (m.sentCount ?? 0) > 0
            ? "sent"
            : null;
  return {
    id,
    conversationId,
    timeMs: t,
    sentAt: new Date(t),
    senderType,
    senderName: outgoing ? (automated ? "Automated" : m.senderUser?.name?.trim() || null) : null,
    kind,
    text,
    file,
    waMessageId: delivery && delivery !== "failed" ? m.id : null,
    isRead: outgoing ? (m.readCount ?? 0) > 0 : null,
    delivery,
    errorCode: failed ? m.errorCode || "error" : null,
    sentByUserId: mine?.userId ?? null,
    sentByName: mine?.userName ?? null,
  };
}

/**
 * DoubleTick's away message ("Thank you for reaching out…", sent by itself outside working hours) is
 * not an agent's reply: it is the outgoing message DoubleTick follows with its "Away message sent"
 * note. It is stored as kind "auto", so the chat stays Pending until someone really answers.
 * (Migration 0023 did the same for messages stored before this.)
 */
const AWAY_NOTE = /^Away message sent/i;
function markAwayMessages<T extends { senderType: string; kind: string; text: string | null; timeMs: number; sentByUserId: string | null; senderName: string | null }>(rows: T[]): T[] {
  const notes = rows.filter((r) => r.senderType === "system" && AWAY_NOTE.test(r.text ?? "")).map((r) => r.timeMs);
  if (!notes.length) return rows;
  for (const r of rows) {
    if (r.senderType === "operator" && r.kind === "text" && !r.sentByUserId && notes.some((t) => t >= r.timeMs && t - r.timeMs <= 10_000)) {
      r.kind = "auto";
      r.senderName = "Automated";
    }
  }
  return rows;
}

/** One refresh of a chat's messages at a time. */
const running = new Map<string, Promise<void>>();

export function dtFetchMessages(conversationId: string): Promise<void> {
  const busy = running.get(conversationId);
  if (busy) return busy;
  const p = doFetch(conversationId).finally(() => running.delete(conversationId));
  running.set(conversationId, p);
  return p;
}

async function doFetch(conversationId: string): Promise<void> {
  const [conv] = await db
    .select({ cursor: waConversations.messageCursorMs, remote: waConversations.remoteModifiedMs })
    .from(waConversations)
    .where(eq(waConversations.id, conversationId))
    .limit(1);
  if (!conv) return;
  // After the first full read, only the last two days (whole days, so nothing at a boundary is missed).
  const since = conv.cursor ? new Date(conv.cursor - 2 * 86_400_000) : undefined;
  const list = await chatMessages(customerOf(conversationId), since);
  const sends = await db
    .select({ messageId: waSends.messageId, userId: waSends.userId, userName: waSends.userName })
    .from(waSends)
    .where(and(eq(waSends.conversationId, conversationId), isNotNull(waSends.messageId)));
  const ours = new Map(sends.map((s) => [s.messageId!, { userId: s.userId, userName: s.userName }]));
  const rows = markAwayMessages(list.filter((m) => m?.id).map((m) => messageRow(conversationId, m, ours)));
  for (let i = 0; i < rows.length; i += 200) {
    await db
      .insert(waMessages)
      .values(rows.slice(i, i + 200))
      .onConflictDoUpdate({
        target: waMessages.id,
        // What changes later: delivery / read ticks, an error, and (once) who typed it. A reply sent
        // from the dashboard is stored at once with the time it was sent; DoubleTick's own details win.
        set: {
          timeMs: sql`excluded.time_ms`,
          sentAt: sql`excluded.sent_at`,
          senderName: sql`excluded.sender_name`,
          text: sql`excluded.text`,
          waMessageId: sql`coalesce(excluded.wa_message_id, ${waMessages.waMessageId})`,
          isRead: sql`coalesce(excluded.is_read, ${waMessages.isRead})`,
          delivery: sql`excluded.delivery`,
          errorCode: sql`excluded.error_code`,
          kind: sql`excluded.kind`,
          // A file sent from the dashboard is stored first with the upload's link; DoubleTick's own copy wins.
          file: sql`coalesce(excluded.file, ${waMessages.file})`,
          sentByUserId: sql`coalesce(${waMessages.sentByUserId}, excluded.sent_by_user_id)`,
          sentByName: sql`coalesce(${waMessages.sentByName}, excluded.sent_by_name)`,
        },
      });
  }
  const newest = rows.reduce((mx, m) => Math.max(mx, m.timeMs), conv.cursor ?? 0);
  await recompute(conversationId, newest || null, conv.remote);
}

// ── Background refresh ───────────────────────────────────────────────────────────────────────────
let watermarkMs: number | null = null;

/**
 * Chats with a new message since the last refresh (DoubleTick lists them newest message first).
 * The first run after a start goes back to the newest stored DoubleTick message, or
 * SALESIQ_BACKFILL_DAYS on a new database; 5 minutes of overlap.
 */
export async function dtRefreshRecent(): Promise<{ seen: number; changed: number }> {
  if (watermarkMs === null) {
    const [row] = await db
      .select({ t: sql<string | null>`max(${waConversations.lastMessageAt})` })
      .from(waConversations)
      .where(eq(waConversations.channel, "doubletick"));
    watermarkMs = row?.t ? new Date(row.t).getTime() : Date.now() - env.SALESIQ_BACKFILL_DAYS * 86_400_000;
  }
  const from = Math.max(0, watermarkMs - 5 * 60_000);
  const startedAt = Date.now();
  let page: { nextChatId: string; nextChatTimestamp: number } | undefined;
  let seen = 0;
  let changed = 0;
  let newest = watermarkMs;
  for (let n = 0; n < 50; n++) {
    const r = await listChats(page);
    const chats = (r.chats ?? []).filter((c) => c.chatType === "INDIVIDUAL" && digitsOf(c.wabaNumber) === ourNumber() && digitsOf(c.phoneNumber));
    const recent = chats.filter((c) => (c.lastMessageTime ?? 0) >= from);
    if (recent.length) {
      const ids = recent.map((c) => dtId(digitsOf(c.phoneNumber)));
      const known = new Set(
        (await db.select({ id: waConversations.id }).from(waConversations).where(inArray(waConversations.id, ids))).map((x) => x.id),
      );
      for (const c of recent) {
        seen++;
        newest = Math.max(newest, c.lastMessageTime ?? 0);
        const id = dtId(digitsOf(c.phoneNumber));
        if (!c.latestCustomerMessageTime && !known.has(id)) continue; // automated messages only
        if (await saveChat(id, c)) changed++;
      }
    }
    const p = r.paginationOptions;
    const oldest = chats.at(-1)?.lastMessageTime ?? 0;
    if (!p?.hasMoreChats || !p.nextChatId || !p.nextChatTimestamp || oldest < from) break;
    page = { nextChatId: p.nextChatId, nextChatTimestamp: p.nextChatTimestamp };
  }
  watermarkMs = Math.min(newest, startedAt);
  return { seen, changed };
}

/** Saves the chat's details; true when DoubleTick changed it since its messages were fetched. */
async function saveChat(id: string, c: DtChat): Promise<boolean> {
  const f = chatFields(c);
  const [row] = await db
    .insert(waConversations)
    .values({ id, ...f })
    .onConflictDoUpdate({ target: waConversations.id, set: { ...f, updatedAt: new Date() } })
    .returning({ remote: waConversations.remoteModifiedMs, done: waConversations.messagesForMs });
  return !row || row.remote !== row.done;
}

/** A chat started from the dashboard (a template to a number): its row, so the reply shows at once. */
export async function ensureDtChat(customerDigits: string): Promise<string> {
  const id = dtId(customerDigits);
  await db
    .insert(waConversations)
    .values({ id, channel: "doubletick", phone: `+${customerDigits}`, stateKey: "open", statusKey: "open", statusLabel: "Open", startedAt: new Date() })
    .onConflictDoNothing();
  return id;
}
