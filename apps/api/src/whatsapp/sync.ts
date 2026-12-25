import { and, desc, eq, gte, isNull, lte, or, sql } from "drizzle-orm";
import { db, waConversations, waMessages, waSends } from "@crm/db";
import { env } from "../config/env.js";
import {
  getConversation,
  listConversations,
  listMessages,
  salesiqConfigured,
  type SiqConversation,
  type SiqMessage,
} from "../integrations/salesiq/client.js";
import { doubletickConfigured } from "../integrations/doubletick/client.js";
import { dtFetchMessages, isDtId } from "./doubletickSync.js";

/**
 * Keeps the WhatsApp chats in wa_conversations / wa_messages in step with SalesIQ (the source of
 * truth). Three ways in, all ending in the same two functions:
 *   - every SALESIQ_SYNC_MINUTES (scheduler.ts): refreshRecent() asks only for chats changed since
 *     the last refresh, then fetchPendingMessages() fetches the messages of chats that changed;
 *   - a SalesIQ webhook call (routes/salesiqWebhook.ts): refreshConversation(id) at once;
 *   - opening a chat on the dashboard: refreshConversation(id) if it hasn't been refreshed lately.
 * Messages are keyed by SalesIQ's own id, so fetching the same one twice stores it once.
 */

const digits = (s: string | undefined | null) => (s ?? "").replace(/\D/g, "");

/** Only chats on our WhatsApp business number. */
export function isOurWhatsapp(c: SiqConversation): boolean {
  const ch = c.visitor?.channel_details;
  return ch?.channel === "whatsapp" && digits(ch.source) === digits(env.SALESIQ_WHATSAPP_NUMBER);
}

const ms = (v: string | number | undefined | null): number | null => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const at = (n: number | null) => (n ? new Date(n) : null);

function conversationFields(c: SiqConversation) {
  const last = c.last_message_info;
  const lastFrom = last?.sender?.type === "visitor" ? "visitor" : last?.sender?.type === "operator" ? "operator" : null;
  const lastReal = last?.type === "text" || last?.type === "file";
  return {
    visitorName: c.visitor?.name ?? null,
    phone: c.visitor?.phone || c.visitor?.people?.primary_phone?.e164_format || null,
    email: c.visitor?.email || null,
    stateKey: c.chat_status?.state_key ?? null,
    statusKey: c.chat_status?.status_key ?? null,
    statusLabel: c.chat_status?.label ?? c.status ?? null,
    attenderName: c.attender?.name ?? null,
    attenderEmail: c.attender?.email ?? null,
    departmentName: c.department?.name ?? null,
    routingRule: c.routing_rule_name || null,
    startedAt: at(ms(c.start_time)),
    remoteModifiedMs: ms(c.last_modified_time),
    // Until the messages are fetched, the list's own "last message" is what the inbox shows.
    ...(lastReal && ms(last?.time)
      ? {
          lastMessageAt: at(ms(last!.time)),
          lastMessageText: last!.type === "file" ? "📎 File" : (last!.message?.text ?? null),
          lastMessageFrom: lastFrom,
        }
      : {}),
  };
}

/** Saves the chat's details; returns true if SalesIQ changed it since its messages were fetched. */
async function saveConversation(c: SiqConversation): Promise<boolean> {
  const f = conversationFields(c);
  const [row] = await db
    .insert(waConversations)
    .values({ id: c.id, ...f })
    .onConflictDoUpdate({ target: waConversations.id, set: { ...f, updatedAt: new Date() } })
    .returning({ remote: waConversations.remoteModifiedMs, done: waConversations.messagesForMs });
  return !row || row.remote !== row.done;
}

function messageRow(conversationId: string, m: SiqMessage) {
  const t = ms(m.time) ?? Date.now();
  const kind = m.type === "text" || m.type === "file" || m.type === "info" ? m.type : "other";
  const s = m.sender;
  const senderType =
    kind === "info" || !s?.type ? "system" : s.is_bot ? "bot" : s.type === "visitor" ? "visitor" : s.type === "operator" ? "operator" : "system";
  const file = m.message?.file;
  return {
    id: m.id,
    conversationId,
    timeMs: t,
    sentAt: new Date(t),
    senderType,
    senderName: s?.name ?? null,
    kind,
    text: (kind === "file" ? m.message?.comment : m.message?.text ?? m.message?.message)?.toString().trim() || null,
    file: file
      ? {
          name: file.name ?? null,
          type: file.type ?? null,
          size: Number(file.size) || null,
          attachmentId: file.attachment_id ?? null,
          width: Number(file.dimensions?.width) || null,
          height: Number(file.dimensions?.height) || null,
        }
      : null,
    waMessageId: m.third_party_msgid ?? null,
    isRead: typeof m.is_read === "boolean" ? m.is_read : null,
  };
}

/** One refresh of a chat's messages at a time (the scheduler, a webhook and a screen can overlap). */
const running = new Map<string, Promise<void>>();

/** Fetches the chat's messages newer than the ones stored, then recomputes its inbox fields. */
export function fetchMessages(conversationId: string): Promise<void> {
  if (isDtId(conversationId)) return dtFetchMessages(conversationId);
  const busy = running.get(conversationId);
  if (busy) return busy;
  const p = doFetchMessages(conversationId).finally(() => running.delete(conversationId));
  running.set(conversationId, p);
  return p;
}

async function doFetchMessages(conversationId: string): Promise<void> {
  const [conv] = await db
    .select({ cursor: waConversations.messageCursorMs, remote: waConversations.remoteModifiedMs })
    .from(waConversations)
    .where(eq(waConversations.id, conversationId))
    .limit(1);
  if (!conv) return;
  let cursor = conv.cursor ?? undefined;
  // from_time includes messages at that very time, so the newest stored one comes back too (and is
  // skipped by its id); 200 pages of 100 is far beyond any real chat, it only stops a runaway loop.
  for (let page = 0; page < 200; page++) {
    const r = await listMessages(conversationId, { from_time: cursor, limit: 100 });
    const rows = (r.data ?? []).filter((m) => m?.id).map((m) => messageRow(conversationId, m));
    if (rows.length) {
      await db
        .insert(waMessages)
        .values(rows)
        .onConflictDoUpdate({
          target: waMessages.id,
          // Only what can change later: WhatsApp's id arrives once it has the message; read ticks.
          set: { waMessageId: sql`coalesce(excluded.wa_message_id, ${waMessages.waMessageId})`, isRead: sql`coalesce(excluded.is_read, ${waMessages.isRead})` },
        });
    }
    const newest = rows.reduce((mx, m) => Math.max(mx, m.timeMs), cursor ?? 0);
    if (!r.more_data_available || newest <= (cursor ?? 0)) {
      cursor = newest || cursor;
      break;
    }
    cursor = newest;
  }
  await matchSends(conversationId);
  await recompute(conversationId, cursor ?? null, conv.remote);
}

/** Links each reply sent from the dashboard to its message in SalesIQ, so it shows who typed it. */
async function matchSends(conversationId: string): Promise<void> {
  const open = await db
    .select()
    .from(waSends)
    .where(and(eq(waSends.conversationId, conversationId), eq(waSends.status, "SENT"), isNull(waSends.messageId)))
    .orderBy(waSends.createdAt);
  for (const s of open) {
    const from = s.createdAt.getTime() - 60_000;
    const to = s.createdAt.getTime() + 10 * 60_000;
    const [m] = await db
      .select({ id: waMessages.id })
      .from(waMessages)
      .where(
        and(
          eq(waMessages.conversationId, conversationId),
          eq(waMessages.senderType, "operator"),
          eq(waMessages.text, s.text),
          isNull(waMessages.sentByUserId),
          gte(waMessages.timeMs, from),
          lte(waMessages.timeMs, to),
        ),
      )
      .orderBy(waMessages.timeMs)
      .limit(1);
    if (!m) continue;
    await db.update(waMessages).set({ sentByUserId: s.userId, sentByName: s.userName }).where(eq(waMessages.id, m.id));
    await db.update(waSends).set({ messageId: m.id }).where(eq(waSends.id, s.id));
  }
}

/** Inbox fields from the stored messages: last message, who is waiting, first response time. */
export async function recompute(conversationId: string, cursor: number | null, remote: number | null): Promise<void> {
  const r = await db.execute<{
    last_at: Date | string | null;
    last_text: string | null;
    last_kind: string | null;
    last_from: string | null;
    last_visitor: Date | string | null;
    last_agent: Date | string | null;
    waiting: number;
    first_response: number | null;
  }>(sql`
    with real as (
      select time_ms, sent_at, sender_type, kind, text from ${waMessages}
      where conversation_id = ${conversationId} and kind in ('text', 'file') and sender_type in ('visitor', 'operator', 'bot')
    ),
    last as (select * from real order by time_ms desc limit 1),
    lv as (select max(time_ms) t from real where sender_type = 'visitor'),
    la as (select max(time_ms) t from real where sender_type = 'operator'),
    fv as (select min(time_ms) t from real where sender_type = 'visitor'),
    fa as (select min(r.time_ms) t from real r, fv where r.sender_type = 'operator' and r.time_ms >= fv.t)
    select
      (select sent_at from last) as last_at,
      (select text from last) as last_text,
      (select kind from last) as last_kind,
      (select case when sender_type = 'visitor' then 'visitor' else 'operator' end from last) as last_from,
      (select to_timestamp(t / 1000.0) from lv) as last_visitor,
      (select to_timestamp(t / 1000.0) from la) as last_agent,
      (select count(*)::int from real, la where sender_type = 'visitor' and time_ms > coalesce(la.t, 0)) as waiting,
      (select ((fa.t - fv.t) / 1000)::int from fa, fv where fa.t is not null) as first_response
  `);
  const x = r.rows[0];
  // Raw query results come back as text for timestamps here, so turn them into dates.
  const d = (v: Date | string | null | undefined) => (v ? new Date(v) : null);
  await db
    .update(waConversations)
    .set({
      ...(x?.last_at
        ? { lastMessageAt: d(x.last_at), lastMessageText: x.last_kind === "file" ? x.last_text || "📎 File" : x.last_text, lastMessageFrom: x.last_from }
        : {}),
      lastVisitorAt: d(x?.last_visitor),
      lastAgentAt: d(x?.last_agent),
      waitingCount: x?.waiting ?? 0,
      firstResponseSec: x?.first_response ?? null,
      messageCursorMs: cursor,
      messagesSyncedAt: new Date(),
      messagesForMs: remote,
      updatedAt: new Date(),
    })
    .where(eq(waConversations.id, conversationId));
}

/** A chat right now: its details and new messages (webhook, or a chat opened on the dashboard). */
export async function refreshConversation(id: string): Promise<boolean> {
  // DoubleTick has no single-chat lookup: its messages are what's needed (details come with the list).
  if (isDtId(id)) {
    await dtFetchMessages(id);
    return true;
  }
  const c = await getConversation(id);
  if (!c || !isOurWhatsapp(c)) return false;
  await saveConversation(c);
  await fetchMessages(id);
  return true;
}

// ── Background refresh ───────────────────────────────────────────────────────────────────────────
let watermarkMs: number | null = null;

/**
 * Chats changed since the last refresh (newest first; SalesIQ sorts by last change). The first run
 * after a start goes back to the newest chat already stored, or SALESIQ_BACKFILL_DAYS on a new
 * database. 5 minutes of overlap so nothing at the boundary is missed.
 */
export async function refreshRecent(): Promise<{ seen: number; changed: number }> {
  if (watermarkMs === null) {
    const [row] = await db
      .select({ t: sql<number | null>`max(${waConversations.remoteModifiedMs})` })
      .from(waConversations);
    watermarkMs = row?.t ? Number(row.t) : Date.now() - env.SALESIQ_BACKFILL_DAYS * 86_400_000;
  }
  const from = Math.max(0, watermarkMs - 5 * 60_000);
  const startedAt = Date.now();
  let toTime: number | undefined;
  let seen = 0;
  let changed = 0;
  let newest = watermarkMs;
  for (let page = 0; page < 500; page++) {
    const r = await listConversations({ limit: 99, ...(toTime ? { to_time: toTime } : {}) });
    const list = (r.data ?? []).filter((c) => (ms(c.last_modified_time) ?? 0) >= from);
    for (const c of list) {
      seen++;
      newest = Math.max(newest, ms(c.last_modified_time) ?? 0);
      if (isOurWhatsapp(c) && (await saveConversation(c))) changed++;
    }
    const oldest = ms(r.data?.at(-1)?.last_modified_time);
    // Stop at the end of the list, or once the page reaches back past the starting point.
    if (!r.more_data_available || !oldest || oldest < from || (toTime && oldest >= toTime)) break;
    toTime = oldest;
  }
  // Never move the starting point past "now" (a slow page shouldn't skip changes made meanwhile).
  watermarkMs = Math.min(newest, startedAt);
  return { seen, changed };
}

/** A chat whose messages failed to fetch is skipped for a while, so it can't hold up the others. */
const failedUntil = new Map<string, number>();

/** Fetches messages for chats that changed, newest first, within a time budget. */
export async function fetchPendingMessages(budgetMs: number): Promise<number> {
  const end = Date.now() + budgetMs;
  let done = 0;
  while (Date.now() < end) {
    const now = Date.now();
    for (const [id, t] of failedUntil) if (t <= now) failedUntil.delete(id);
    const batch = (
      await db
        .select({ id: waConversations.id })
        .from(waConversations)
        .where(or(isNull(waConversations.messagesForMs), sql`${waConversations.messagesForMs} is distinct from ${waConversations.remoteModifiedMs}`))
        .orderBy(desc(waConversations.remoteModifiedMs))
        .limit(20 + failedUntil.size)
    ).filter((r) => !failedUntil.has(r.id));
    if (!batch.length) break;
    for (const { id } of batch.slice(0, 20)) {
      if (Date.now() >= end) break;
      try {
        await fetchMessages(id);
        done++;
      } catch (err) {
        failedUntil.set(id, Date.now() + 10 * 60_000);
        console.error(`[whatsapp] messages of chat ${id} failed (skipped for 10 min):`, err instanceof Error ? err.message : err);
      }
    }
  }
  return done;
}

export function whatsappReady(): boolean {
  return salesiqConfigured() || doubletickConfigured();
}

