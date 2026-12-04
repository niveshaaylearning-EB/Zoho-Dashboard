import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Isolated throwaway database. No source is configured, so scheduled scans finish instantly and fetch nothing.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobs-sched-"));
process.env.PGLITE_DIR = dir;
delete process.env.DATABASE_URL;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_AUTH_TOKEN;
for (const k of ["ADZUNA_APP_ID", "ADZUNA_APP_KEY", "JOOBLE_API_KEY", "SERPAPI_API_KEY"]) delete process.env[k];
(globalThis as { __jobsDb?: unknown }).__jobsDb = undefined;

describe("lastDueSlot", () => {
  const ist = ["08:00", "13:00", "19:00"];
  it("finds the slot being due and missed slots inside the catch-up window", async () => {
    const { lastDueSlot } = await import("@/lib/scheduler");
    expect(lastDueSlot(ist, "Asia/Kolkata", new Date("2026-12-03T02:30:20Z"))?.toISOString()).toBe("2026-12-03T02:30:00.000Z"); // 08:00 IST
    expect(lastDueSlot(ist, "Asia/Kolkata", new Date("2026-12-03T04:15:00Z"))?.toISOString()).toBe("2026-12-03T02:30:00.000Z"); // woke at 09:45 IST
    expect(lastDueSlot(ist, "Asia/Kolkata", new Date("2026-12-03T04:30:00Z"))?.toISOString()).toBe("2026-12-03T02:30:00.000Z"); // exactly 2h late
    expect(lastDueSlot(ist, "Asia/Kolkata", new Date("2026-12-03T04:31:00Z"))).toBeNull(); // too late: skipped
    expect(lastDueSlot(ist, "Asia/Kolkata", new Date("2026-12-03T02:29:59Z"))).toBeNull(); // 07:59 IST: nothing due
    expect(lastDueSlot(ist, "Asia/Kolkata", new Date("2026-12-03T13:45:00Z"))?.toISOString()).toBe("2026-12-03T13:30:00.000Z"); // 19:15 IST
    expect(lastDueSlot([], "Asia/Kolkata", new Date())).toBeNull();
  });
  it("shows the next slot in the configured timezone", async () => {
    const { nextScanTime } = await import("@/lib/scheduler");
    expect(nextScanTime(ist, "Asia/Kolkata", new Date("2026-12-03T02:31:00Z"))?.toISOString()).toBe("2026-12-03T07:30:00.000Z"); // 13:00 IST
    expect(nextScanTime(ist, "Asia/Kolkata", new Date("2026-12-03T13:31:00Z"))?.toISOString()).toBe("2026-12-04T02:30:00.000Z"); // next morning
  });
});

describe("schedulerTick", () => {
  let db: Awaited<ReturnType<typeof import("@/db").getDb>>;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let tick: (now?: Date) => Promise<void>;
  // Scan records take started_at from the database clock, so slots are placed relative to the real time.
  const R = new Date();
  const utcSlot = (minutesAgo: number) => new Date(R.getTime() - minutesAgo * 60000).toISOString().slice(11, 16);
  const setSchedule = (scanTimes: string[], schedulerEnabled = true) =>
    db.update(schema.searchPreferences).set({ scanTimes, timezone: "UTC", schedulerEnabled }).where(eq(schema.searchPreferences.id, 1));
  const runs = () => db.select().from(schema.scanRuns);

  beforeAll(async () => {
    ({ schema } = await import("@/db"));
    db = await (await import("@/db")).getDb();
    ({ eq } = await import("drizzle-orm"));
    // Never reach real job boards from tests: drop the seeded monitored boards.
    await db.update(schema.companies).set({ isMonitored: false });
    ({ schedulerTick: tick } = await import("@/lib/scheduler"));
  });

  it("skips a slot missed by more than the catch-up window", async () => {
    await setSchedule([utcSlot(130)]);
    await tick(R);
    expect(await runs()).toHaveLength(0);
  });

  it("treats a manual scan started after the slot as covering it", async () => {
    await db.insert(schema.scanRuns).values({ trigger: "manual", status: "completed", startedAt: new Date(R.getTime() - 5 * 60000), finishedAt: new Date(R.getTime() - 4 * 60000) });
    await setSchedule([utcSlot(10)]);
    await tick(R);
    expect(await runs()).toHaveLength(1);
  });

  it("catches up a missed slot once, then stays quiet until the next slot", async () => {
    await setSchedule([utcSlot(1)]);
    await tick(R);
    let all = await runs();
    expect(all.filter((r) => r.trigger === "scheduled")).toHaveLength(1);
    expect(all.find((r) => r.trigger === "scheduled")?.status).toBe("completed");
    await tick(new Date(R.getTime() + 60000));
    await tick(new Date(R.getTime() + 120000));
    all = await runs();
    expect(all.filter((r) => r.trigger === "scheduled")).toHaveLength(1);
  });

  it("does nothing when scheduled scans are turned off", async () => {
    await setSchedule([utcSlot(0)], false);
    const before = (await runs()).length;
    await tick(R);
    expect(await runs()).toHaveLength(before);
  });
});
