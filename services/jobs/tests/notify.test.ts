import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Notification delivery with every external service stubbed: no message leaves this machine.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobs-notify-"));
process.env.PGLITE_DIR = dir;
delete process.env.DATABASE_URL;
(globalThis as { __jobsDb?: unknown }).__jobsDb = undefined;
Object.assign(process.env, {
  APP_URL: "https://app.example.test/",
  SMTP_HOST: "smtp.example.test",
  SMTP_USER: "sender@example.test",
  SMTP_PASS: "test-pass",
  NOTIFY_EMAIL_TO: "me@example.test",
  TELEGRAM_BOT_TOKEN: "test-bot-token",
  TELEGRAM_CHAT_ID: "4242",
  TWILIO_ACCOUNT_SID: "ACtest",
  TWILIO_AUTH_TOKEN: "test-auth",
  TWILIO_WHATSAPP_FROM: "+14155550100",
  WHATSAPP_TO: "+919800000000",
});

const sendMail = vi.fn<(msg: Record<string, unknown>) => Promise<{ messageId: string }>>(async () => ({ messageId: "x" }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) }, createTransport: () => ({ sendMail }) }));

type Call = { url: string; init?: RequestInit };
let calls: Call[] = [];
let telegramStatus = 200;
const fetchStub = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  calls.push({ url, init });
  if (url.startsWith("https://api.telegram.org/")) return new Response(JSON.stringify({ ok: telegramStatus === 200, description: telegramStatus === 200 ? undefined : "Unauthorized" }), { status: telegramStatus });
  if (url.startsWith("https://api.twilio.com/")) return new Response(JSON.stringify({ sid: "SM1" }), { status: 201 });
  return new Response("unexpected", { status: 500 });
});

describe("notifications", () => {
  let db: Awaited<ReturnType<typeof import("@/db").getDb>>;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;

  beforeAll(async () => {
    vi.stubGlobal("fetch", fetchStub);
    ({ schema } = await import("@/db"));
    db = await (await import("@/db")).getDb();
    ({ eq } = await import("drizzle-orm"));
    const { getPrefs } = await import("@/lib/settings");
    const p = await getPrefs();
    await db
      .update(schema.searchPreferences)
      .set({ notificationPrefs: { ...p.notificationPrefs, email: true, telegram: true, whatsapp: true } })
      .where(eq(schema.searchPreferences.id, 1));
  });
  beforeEach(() => {
    calls = [];
    sendMail.mockClear();
    telegramStatus = 200;
  });

  it("delivers to every enabled channel once, with a link back to the app", async () => {
    const { notify } = await import("@/lib/notify");
    expect(await notify({ type: "system", title: "Test alert", body: "Body line", href: "/jobs/7", dedupeKey: "t:1" })).toBe(true);

    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0][0]).toMatchObject({ to: "me@example.test", subject: "[Job Assistant] Test alert" });
    expect(String(sendMail.mock.calls[0][0].text)).toContain("https://app.example.test/jobs/7");

    const tg = calls.find((c) => c.url.startsWith("https://api.telegram.org/"))!;
    expect(tg.url).toBe("https://api.telegram.org/bottest-bot-token/sendMessage");
    expect(JSON.parse(String(tg.init?.body))).toMatchObject({ chat_id: "4242", text: "Test alert\nBody line\nhttps://app.example.test/jobs/7" });

    const wa = calls.find((c) => c.url.startsWith("https://api.twilio.com/"))!;
    expect(wa.url).toBe("https://api.twilio.com/2010-04-01/Accounts/ACtest/Messages.json");
    expect((wa.init?.headers as Record<string, string>).Authorization).toBe("Basic " + Buffer.from("ACtest:test-auth").toString("base64"));
    const form = new URLSearchParams(String(wa.init?.body));
    expect(form.get("From")).toBe("whatsapp:+14155550100");
    expect(form.get("To")).toBe("whatsapp:+919800000000");

    const [row] = await db.select().from(schema.notifications).where(eq(schema.notifications.dedupeKey, "t:1"));
    expect(row.channelsSent).toEqual({ email: "sent", telegram: "sent", whatsapp: "sent" });

    // The same event never notifies twice.
    expect(await notify({ type: "system", title: "Test alert", dedupeKey: "t:1" })).toBe(false);
    expect(calls).toHaveLength(2);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it("records a failed channel without blocking the others", async () => {
    const { notify } = await import("@/lib/notify");
    telegramStatus = 401;
    await notify({ type: "system", title: "Second", dedupeKey: "t:2" });
    const [row] = await db.select().from(schema.notifications).where(eq(schema.notifications.dedupeKey, "t:2"));
    expect(row.channelsSent?.telegram).toMatch(/^failed: Telegram HTTP 401/);
    expect(row.channelsSent?.email).toBe("sent");
    expect(row.channelsSent?.whatsapp).toBe("sent");
  });

  it("sends follow-up and interview reminders once each", async () => {
    const { runReminders } = await import("@/lib/notify");
    const [app] = await db
      .insert(schema.applications)
      .values({ companyName: "Reminder Co", position: "Operations Lead", stage: "applied", nextFollowUpAt: new Date(Date.now() - 3600000) })
      .returning();
    await db.insert(schema.applications).values({ companyName: "Closed Co", position: "Analyst", stage: "rejected", nextFollowUpAt: new Date(Date.now() - 3600000) });
    await db.insert(schema.interviews).values({ applicationId: app.id, scheduledAt: new Date(Date.now() + 5 * 3600000), round: "HR", mode: "video" });

    expect(await runReminders()).toBe(2); // the rejected application gets no follow-up
    expect(await runReminders()).toBe(0);
    const rows = await db.select().from(schema.notifications).where(eq(schema.notifications.applicationId, app.id));
    expect(rows.map((r) => r.type).sort()).toEqual(["follow_up", "interview"]);
    expect(rows.find((r) => r.type === "interview")?.title).toMatch(/^Interview .*: Operations Lead at Reminder Co$/);
  });

  it("sends at most ten job alerts per run, best first, and sums up the rest in one notification", async () => {
    const { ingestJobs } = await import("@/lib/ingest");
    const { analyzeJobs } = await import("@/lib/matching");
    const { notifyForJobs, MAX_JOB_ALERTS_PER_RUN } = await import("@/lib/notify");
    const { inArray } = await import("drizzle-orm");
    const raw = Array.from({ length: 13 }, (_, i) => ({
      title: "Wealth Operations Manager",
      companyName: `Alert Test Broking ${i}`,
      locationRaw: "Mumbai",
      description: "Stock broking. Lead the wealth operations team: KYC/AML, client onboarding, MIS reporting. 5-8 years experience.",
      sourceUrl: `https://example.test/alerts/${i}`,
    }));
    const { newIds } = await ingestJobs(raw, "manual", "Test", { skipRelevanceFilter: true });
    expect(newIds).toHaveLength(13);
    await analyzeJobs(newIds);
    // Give each job a distinct high score, the last one best.
    for (const [i, id] of newIds.entries()) await db.update(schema.jobMatches).set({ score: 86 + i }).where(eq(schema.jobMatches.jobId, id));
    sendMail.mockClear();

    expect(await notifyForJobs(newIds, { digestKey: "scan:test:alerts" })).toBe(MAX_JOB_ALERTS_PER_RUN + 1);
    const alerts = await db.select().from(schema.notifications).where(inArray(schema.notifications.jobId, newIds));
    expect(alerts).toHaveLength(10);
    expect(alerts.map((a) => a.jobId).sort((a, b) => a! - b!)).toEqual(newIds.slice(3)); // the ten best scores
    expect(alerts.every((a) => a.type === "high_match")).toBe(true);
    const [summary] = await db.select().from(schema.notifications).where(eq(schema.notifications.dedupeKey, "scan:test:alerts"));
    expect(summary).toMatchObject({ type: "job_digest", title: "3 more matching jobs found", href: "/jobs?view=new&sort=score&minScore=50" });
    expect(summary.body).toMatch(/^Best of the rest: Wealth Operations Manager at Alert Test Broking 2 \(88%\); /);
    expect(sendMail).toHaveBeenCalledTimes(11); // each channel gets 10 alerts and 1 summary, not 13 alerts

    // A repeat run for the same jobs sends nothing.
    expect(await notifyForJobs(newIds, { digestKey: "scan:test:alerts" })).toBe(0);
  });
});
