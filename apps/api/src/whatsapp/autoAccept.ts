import { env } from "../config/env.js";
import { listConversations, pickupConversation, salesiqConfigured, SalesiqError } from "../integrations/salesiq/client.js";
import { logAudit } from "../services/jobService.js";
import { isOurWhatsapp, refreshConversation } from "./sync.js";

/**
 * SalesIQ auto-accept, around the clock (asked 2026-12-29). A WhatsApp chat that no operator
 * accepts in time becomes "Missed" and then "Converted As Request", and after that SalesIQ refuses
 * every reply. So every SALESIQ_AUTO_ACCEPT_SECONDS this looks at the newest chats on our SalesIQ
 * number and accepts ("picks up") each one that is waiting, as this API's login (the "Niveshaay"
 * operator, which must be online in SalesIQ for chats to wait for it at all). Replies from the
 * dashboard then work for the whole 24-hour window.
 *
 * Accepting sends the client nothing: it only assigns the chat. A chat is tried at most twice in
 * ten minutes, so one SalesIQ refuses (already taken, no longer waiting) is not asked about again
 * every few seconds. 0 = off. The SalesIQ webhook, if it is ever set up, makes no difference here.
 *
 * Each acceptance and each refusal is also written to audit_logs (whatsapp.auto_accept /
 * whatsapp.auto_accept_refused, the SalesIQ chat id only, no phone or name), so it can be checked
 * from the database at any time.
 */
const tried = new Map<string, { n: number; at: number }>();
let timer: ReturnType<typeof setInterval> | null = null;
let busy = false;
// SalesIQ publishes no request limit; if it ever says "too many", the checks pause for two minutes.
let pausedUntil = 0;
let stats = { accepted: 0, refused: 0, lastAccepted: null as Date | null, lastError: null as string | null };

export function autoAcceptStatus() {
  return { on: timer !== null, everySeconds: env.SALESIQ_AUTO_ACCEPT_SECONDS, ...stats };
}

/**
 * Whether this chat may still be waiting for an operator: anything not yet connected and not over.
 * (SalesIQ's own name for the waiting state isn't documented, so nothing narrower is assumed.)
 */
export function isWaiting(state: string | undefined): boolean {
  const s = (state ?? "").toLowerCase();
  return s !== "" && s !== "connected" && s !== "end";
}

async function round() {
  if (busy || Date.now() < pausedUntil) return;
  busy = true;
  try {
    const list = await listConversations({ limit: 15 });
    const now = Date.now();
    for (const [id, t] of tried) if (now - t.at > 10 * 60_000) tried.delete(id);
    for (const c of list.data ?? []) {
      if (!isOurWhatsapp(c) || !isWaiting(c.chat_status?.state_key)) continue;
      const t = tried.get(c.id);
      if (t && t.n >= 2) continue;
      tried.set(c.id, { n: (t?.n ?? 0) + 1, at: t?.at ?? now });
      try {
        await pickupConversation(c.id);
        stats.accepted++;
        stats.lastAccepted = new Date();
        tried.set(c.id, { n: 2, at: now });
        console.log(`[whatsapp] auto-accepted SalesIQ chat ${c.id} (${c.chat_status?.label ?? c.chat_status?.state_key})`);
        void refreshConversation(c.id).catch(() => undefined);
        void logAudit({ action: "whatsapp.auto_accept", entityType: "salesiq_chat", entityId: c.id, details: { state: c.chat_status?.state_key ?? null, label: c.chat_status?.label ?? null } }).catch(() => undefined);
      } catch (err) {
        stats.refused++;
        stats.lastError = err instanceof SalesiqError ? `${err.status}: ${err.message}` : String(err instanceof Error ? err.message : err);
        void logAudit({ action: "whatsapp.auto_accept_refused", entityType: "salesiq_chat", entityId: c.id, details: { state: c.chat_status?.state_key ?? null, label: c.chat_status?.label ?? null, code: err instanceof SalesiqError ? err.code ?? null : null, error: stats.lastError } }).catch(() => undefined);
        console.warn(`[whatsapp] couldn't auto-accept chat ${c.id} (${c.chat_status?.label ?? c.chat_status?.state_key}): ${stats.lastError}`);
      }
    }
  } catch (err) {
    // A failed look (SalesIQ briefly unreachable) is simply tried again next round.
    stats.lastError = String(err instanceof Error ? err.message : err);
    if (err instanceof SalesiqError && err.status === 429) {
      pausedUntil = Date.now() + 2 * 60_000;
      console.warn("[whatsapp] SalesIQ says too many requests; auto-accept pauses for 2 minutes");
    }
  } finally {
    busy = false;
  }
}

export function startAutoAccept() {
  if (!salesiqConfigured() || env.SALESIQ_AUTO_ACCEPT_SECONDS <= 0) return;
  timer = setInterval(() => void round(), env.SALESIQ_AUTO_ACCEPT_SECONDS * 1000);
  timer.unref?.();
  console.log(`[whatsapp] auto-accepting waiting SalesIQ chats every ${env.SALESIQ_AUTO_ACCEPT_SECONDS} s`);
}

export function stopAutoAccept() {
  if (timer) clearInterval(timer);
  timer = null;
}
