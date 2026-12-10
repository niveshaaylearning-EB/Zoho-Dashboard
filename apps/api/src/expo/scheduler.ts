import { and, eq, gte, ne } from "drizzle-orm";
import { db, expoRuns } from "@crm/db";
import { getExpoConfig } from "./settings.js";
import { closeStaleRuns, currentRun, startRun, type RunType } from "./runner.js";

/**
 * Expo's automatic runs (blueprint §5), inside the API process so they keep going wherever the API
 * is deployed — no laptop or IDE needed. Every 10 minutes: if nothing is running, start the next
 * job that's due. Daily jobs run once per India-time day from the configured hour; weekly jobs once
 * per week on the configured day. Searches inside each job respect the daily allowance.
 */
const DAILY: RunType[] = ["core", "rotation", "monitor", "reverify", "deadline"];
const WEEKLY: RunType[] = ["long_horizon", "rescore", "suggest"];
const TICK_MS = 10 * 60_000;

function istNow() {
  const d = new Date(Date.now() + 5.5 * 3600_000); // shift so UTC getters read India time
  return { hour: d.getUTCHours(), day: d.getUTCDay(), date: d.toISOString().slice(0, 10) };
}

async function ranSince(type: RunType, since: Date): Promise<boolean> {
  const [row] = await db
    .select({ id: expoRuns.id })
    .from(expoRuns)
    .where(and(eq(expoRuns.runType, type), gte(expoRuns.startedAt, since), ne(expoRuns.status, "FAILED")))
    .limit(1);
  return !!row;
}

async function tick() {
  if (currentRun()) return;
  // Nothing runs in this process, so a run still RUNNING after 12 hours was left behind (its final save failed
  // while the database was unreachable): close it so it doesn't count as today's run.
  await closeStaleRuns(12 * 3600_000);
  const cfg = await getExpoConfig();
  if (!cfg.schedule.enabled) return;
  const now = istNow();
  if (now.hour < cfg.schedule.dailyHourIst) return;
  const startOfDay = new Date(`${now.date}T00:00:00+05:30`);
  const startOfWeek = new Date(startOfDay.getTime() - ((now.day - cfg.schedule.weeklyDayIst + 7) % 7) * 86_400_000);
  const due: RunType[] = [];
  if (now.day === cfg.schedule.weeklyDayIst) for (const t of WEEKLY) if (!(await ranSince(t, startOfWeek))) due.push(t);
  for (const t of DAILY) if (!(await ranSince(t, startOfDay))) due.push(t);
  if (!due.length) return;
  // Weekly jobs first on their day, so the long-horizon search gets its share of the allowance.
  const order: RunType[] = ["core", "long_horizon", "rotation", "monitor", "reverify", "deadline", "rescore", "suggest"];
  const next = order.find((t) => due.includes(t))!;
  try {
    await startRun(next);
    console.log(`[expo] scheduled ${next} run started`);
  } catch (err) {
    console.error(`[expo] scheduled ${next} run not started:`, (err as Error).message);
  }
}

let timer: ReturnType<typeof setInterval> | null = null;

export async function startExpoScheduler() {
  // Timers first: a database blip during start-up must not switch the schedule off until the next restart.
  try {
    await closeStaleRuns();
  } catch (err) {
    console.error("[expo] closing interrupted runs failed (the 10-minute check retries):", (err as Error).message);
  }
  timer = setInterval(() => void tick().catch((err) => console.error("[expo] scheduler:", err)), TICK_MS);
  // First check shortly after start-up.
  setTimeout(() => void tick().catch((err) => console.error("[expo] scheduler:", err)), 60_000);
  console.log("[expo] scheduler started (checks every 10 minutes)");
}

export function stopExpoScheduler() {
  if (timer) clearInterval(timer);
}
