import { lt } from "drizzle-orm";
import { db, waEvents } from "@crm/db";
import { env } from "../config/env.js";
import { salesiqConfigured } from "../integrations/salesiq/client.js";
import { doubletickConfigured } from "../integrations/doubletick/client.js";
import { fetchPendingMessages, refreshRecent } from "./sync.js";
import { dtRefreshRecent } from "./doubletickSync.js";

/**
 * Background refresh of the WhatsApp section from SalesIQ and DoubleTick (each number on its own:
 * one failing never holds up the other), inside the API process (so it runs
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
    const problems: string[] = [];
    let changed = 0;
    for (const [name, on, refresh] of [
      ["SalesIQ", salesiqConfigured(), refreshRecent],
      ["DoubleTick", doubletickConfigured(), dtRefreshRecent],
    ] as const) {
      if (!on) continue;
      try {
        changed += (await refresh()).changed;
      } catch (err) {
        problems.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const fetched = await fetchPendingMessages(50_000);
    lastRun = problems.length
      ? { at: new Date(), ok: false, note: problems.join("; ") }
      : { at: new Date(), ok: true, note: `${changed} changed, ${fetched} refreshed` };
    if (problems.length) console.error("[whatsapp] refresh problem:", lastRun.note);
    else if (changed || fetched) console.log(`[whatsapp] refresh: ${lastRun.note}`);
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
  if (!salesiqConfigured() && !doubletickConfigured()) {
    console.log("[whatsapp] neither SalesIQ (SALESIQ_*) nor DoubleTick (DOUBLETICK_API_KEY) set up — WhatsApp section idle");
    return;
  }
  if (env.SALESIQ_SYNC_MINUTES <= 0) {
    console.log("[whatsapp] background refresh off (SALESIQ_SYNC_MINUTES=0)");
    return;
  }
  // First round shortly after start (not during it), then on the interval.
  setTimeout(() => void round(), 15_000);
  timer = setInterval(() => void round(), env.SALESIQ_SYNC_MINUTES * 60_000);
  const from = [salesiqConfigured() && "SalesIQ", doubletickConfigured() && "DoubleTick"].filter(Boolean).join(" and ");
  console.log(`[whatsapp] refreshing from ${from} every ${env.SALESIQ_SYNC_MINUTES} minute(s)`);
}

export function stopWhatsappScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
