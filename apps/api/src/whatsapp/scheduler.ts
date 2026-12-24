import { lt } from "drizzle-orm";
import { db, waEvents } from "@crm/db";
import { env } from "../config/env.js";
import { salesiqConfigured } from "../integrations/salesiq/client.js";
import { fetchPendingMessages, refreshRecent } from "./sync.js";

/**
 * Background refresh of the WhatsApp section from SalesIQ, inside the API process (so it runs
 * wherever the API is deployed). Every SALESIQ_SYNC_MINUTES: the chats changed since last time,
 * then their new messages (at most ~50 s of fetching per round; a first fill of older chats
 * simply continues over the next rounds). One round at a time; a failed round is logged and the
 * next one tries again. The webhook (routes/salesiqWebhook.ts) makes new messages instant; this is
 * what catches anything a webhook call missed.
 */
let timer: ReturnType<typeof setInterval> | null = null;
let busy = false;
let lastRun: { at: Date; ok: boolean; note: string } | null = null;

export function whatsappSyncStatus() {
  return lastRun;
}

async function round() {
  if (busy) return;
  busy = true;
  try {
    const { changed } = await refreshRecent();
    const fetched = await fetchPendingMessages(50_000);
    lastRun = { at: new Date(), ok: true, note: `${changed} changed, ${fetched} refreshed` };
    if (changed || fetched) console.log(`[whatsapp] refresh: ${lastRun.note}`);
    // Webhook calls older than 30 days have done their job.
    await db.delete(waEvents).where(lt(waEvents.receivedAt, new Date(Date.now() - 30 * 86_400_000)));
  } catch (err) {
    lastRun = { at: new Date(), ok: false, note: err instanceof Error ? err.message : String(err) };
    console.error("[whatsapp] refresh failed:", lastRun.note);
  } finally {
    busy = false;
  }
}

export function startWhatsappScheduler() {
  if (!salesiqConfigured()) {
    console.log("[whatsapp] SalesIQ not set up (SALESIQ_*) — WhatsApp section idle");
    return;
  }
  if (env.SALESIQ_SYNC_MINUTES <= 0) {
    console.log("[whatsapp] background refresh off (SALESIQ_SYNC_MINUTES=0)");
    return;
  }
  // First round shortly after start (not during it), then on the interval.
  setTimeout(() => void round(), 15_000);
  timer = setInterval(() => void round(), env.SALESIQ_SYNC_MINUTES * 60_000);
  console.log(`[whatsapp] refreshing from SalesIQ every ${env.SALESIQ_SYNC_MINUTES} minute(s)`);
}

export function stopWhatsappScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
