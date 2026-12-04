import "server-only";
import { and, gte, inArray } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { getPrefs } from "@/lib/settings";
import { createScanRun, executeScan, ScanInProgressError } from "@/lib/scan";
import { runReminders } from "@/lib/notify";

type SchedState = { started: boolean; lastTick?: Date; lastScheduledRun?: Date; lastError?: string };
const g = globalThis as unknown as { __jobsScheduler?: SchedState };
export const schedulerState: SchedState = (g.__jobsScheduler ??= { started: false });

export function internalSchedulerWanted() {
  return process.env.ENABLE_INTERNAL_SCHEDULER !== "false" && !process.env.VERCEL;
}

const clocks = new Map<string, Intl.DateTimeFormat>();
function localHHMM(tz: string, d = new Date()) {
  let f = clocks.get(tz);
  if (!f) clocks.set(tz, (f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })));
  return f.format(d);
}

/** A slot missed while the server was stopped or asleep still runs if the server is back within this window. */
export const CATCH_UP_MINUTES = 120;

/** The most recent scan slot at or before `now` (to the minute), if it falls within the catch-up window. */
export function lastDueSlot(scanTimes: string[], tz: string, now = new Date(), windowMin = CATCH_UP_MINUTES): Date | null {
  if (!scanTimes.length) return null;
  const base = Math.floor(now.getTime() / 60000) * 60000;
  for (let back = 0; back <= windowMin; back++) {
    const d = new Date(base - back * 60000);
    if (scanTimes.includes(localHHMM(tz, d))) return d;
  }
  return null;
}

/**
 * Called every minute. Runs a scan for the latest due slot unless a full scan (scheduled, cron or manual)
 * has already started since that slot. A slot that is busy with another scan is retried on the next tick.
 */
export async function schedulerTick(now = new Date()) {
  schedulerState.lastTick = now;
  const prefs = await getPrefs();
  const due = prefs.schedulerEnabled ? lastDueSlot(prefs.scanTimes, prefs.timezone, now) : null;
  if (due) {
    const db = await getDb();
    // started_at comes from the database clock; the 2-minute margin absorbs app/database clock skew.
    const covered = await db
      .select({ id: schema.scanRuns.id })
      .from(schema.scanRuns)
      .where(and(inArray(schema.scanRuns.trigger, ["scheduled", "cron", "manual"]), gte(schema.scanRuns.startedAt, new Date(due.getTime() - 2 * 60000))))
      .limit(1);
    if (!covered.length) {
      try {
        const run = await createScanRun("scheduled");
        schedulerState.lastScheduledRun = now;
        await executeScan(run.id);
      } catch (err) {
        if (!(err instanceof ScanInProgressError)) schedulerState.lastError = (err as Error).message;
      }
    }
  }
  if (now.getMinutes() % 15 === 0) {
    try {
      await runReminders();
    } catch (err) {
      schedulerState.lastError = (err as Error).message;
    }
  }
}

export async function startInternalScheduler() {
  if (schedulerState.started || !internalSchedulerWanted()) return;
  schedulerState.started = true;
  const cron = await import("node-cron");
  cron.schedule("* * * * *", () => {
    schedulerTick().catch((err) => {
      schedulerState.lastError = (err as Error).message;
      console.error("[scheduler]", err);
    });
  });
  console.log("[scheduler] internal scheduler started (checks every minute)");
}

/** Next scheduled scan time, for display. */
export function nextScanTime(scanTimes: string[], tz: string, from = new Date()): Date | null {
  if (!scanTimes.length) return null;
  for (let addMin = 1; addMin <= 48 * 60; addMin++) {
    const d = new Date(from.getTime() + addMin * 60000);
    if (scanTimes.includes(localHHMM(tz, d))) return new Date(Math.floor(d.getTime() / 60000) * 60000);
  }
  return null;
}
