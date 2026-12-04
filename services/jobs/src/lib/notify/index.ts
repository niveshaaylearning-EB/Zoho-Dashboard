import "server-only";
import { and, eq, gte, inArray, isNotNull, isNull, lte, notInArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { getPrefs } from "@/lib/settings";
import { formatLpa } from "@/lib/parse/salary";

export type NotifyInput = {
  type: "high_match" | "high_salary" | "remote_match" | "preferred_company" | "job_digest" | "follow_up" | "interview" | "scan" | "system";
  title: string;
  body?: string;
  href?: string;
  jobId?: number;
  applicationId?: number;
  dedupeKey?: string;
};

export function channelStatus() {
  return {
    email: Boolean(process.env.SMTP_HOST && process.env.NOTIFY_EMAIL_TO),
    telegram: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID),
    whatsapp: Boolean(
      process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_WHATSAPP_FROM && process.env.WHATSAPP_TO,
    ),
  };
}

const appUrl = () => (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");

export async function sendEmail(subject: string, text: string) {
  const nodemailer = await import("nodemailer");
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT ?? 587),
    secure: process.env.SMTP_SECURE === "true",
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
  await transport.sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to: process.env.NOTIFY_EMAIL_TO,
    subject,
    text,
  });
}

export async function sendTelegram(text: string) {
  const res = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }),
  });
  if (!res.ok) throw new Error(`Telegram HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

export async function sendWhatsApp(text: string) {
  const sid = process.env.TWILIO_ACCOUNT_SID!;
  const body = new URLSearchParams({
    From: `whatsapp:${process.env.TWILIO_WHATSAPP_FROM}`,
    To: `whatsapp:${process.env.WHATSAPP_TO}`,
    Body: text.slice(0, 1500),
  });
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
  if (!res.ok) throw new Error(`Twilio HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

/** Create a dashboard notification (once per dedupeKey) and deliver to enabled external channels. */
export async function notify(n: NotifyInput): Promise<boolean> {
  const db = await getDb();
  const prefs = (await getPrefs()).notificationPrefs;
  const [row] = await db
    .insert(schema.notifications)
    .values({ ...n, body: n.body ?? null, href: n.href ?? null, dedupeKey: n.dedupeKey ?? null })
    .onConflictDoNothing()
    .returning({ id: schema.notifications.id });
  if (!row) return false; // already notified

  const ch = channelStatus();
  const sent: Record<string, string> = {};
  const text = `${n.title}${n.body ? `\n${n.body}` : ""}${n.href ? `\n${appUrl()}${n.href}` : ""}`;
  const tasks: [string, boolean, () => Promise<void>][] = [
    ["email", prefs.email && ch.email, () => sendEmail(`[Job Assistant] ${n.title}`, text)],
    ["telegram", prefs.telegram && ch.telegram, () => sendTelegram(text)],
    ["whatsapp", prefs.whatsapp && ch.whatsapp, () => sendWhatsApp(text)],
  ];
  for (const [name, enabled, fn] of tasks) {
    if (!enabled) continue;
    try {
      await fn();
      sent[name] = "sent";
    } catch (err) {
      sent[name] = `failed: ${(err as Error).message.slice(0, 200)}`;
    }
  }
  if (Object.keys(sent).length) await db.update(schema.notifications).set({ channelsSent: sent }).where(eq(schema.notifications.id, row.id));
  return true;
}

/**
 * At most this many job alerts go out one by one per scan or import. When more jobs qualify at once (typically the
 * first scan of a new source), the best ones are sent and one summary covers the rest, so no channel is flooded.
 */
export const MAX_JOB_ALERTS_PER_RUN = 10;

/**
 * Evaluate notification rules for freshly analysed jobs. digestKey identifies the run, so its summary is sent once.
 * Returns the number of notifications created.
 */
export async function notifyForJobs(jobIds: number[], opts: { digestKey?: string } = {}) {
  if (!jobIds.length) return 0;
  const db = await getDb();
  const p = (await getPrefs()).notificationPrefs;
  const rows = await db
    .select({
      id: schema.jobs.id,
      title: schema.jobs.title,
      company: schema.jobs.companyName,
      workMode: schema.jobs.workMode,
      city: schema.jobs.city,
      country: schema.jobs.country,
      min: schema.jobs.salaryMinLpa,
      max: schema.jobs.salaryMaxLpa,
      salaryType: schema.jobs.salaryType,
      score: schema.jobMatches.score,
      preferred: schema.companies.isPreferred,
    })
    .from(schema.jobs)
    .innerJoin(schema.jobMatches, eq(schema.jobMatches.jobId, schema.jobs.id))
    .leftJoin(schema.companies, eq(schema.companies.id, schema.jobs.companyId))
    .where(inArray(schema.jobs.id, jobIds));
  const alerts: { n: NotifyInput; score: number; job: string }[] = [];
  for (const j of rows) {
    const where = j.country && j.country !== "India" ? `Remote (${j.country})` : j.workMode === "remote" ? "Remote" : (j.city ?? "India");
    const pay = j.max != null ? ` · ${formatLpa(j.min, j.max)}${j.salaryType === "estimated" ? " (est.)" : ""}` : "";
    const body = `${j.company} · ${where}${pay} · Match ${j.score}%`;
    const base = { body, href: `/jobs/${j.id}`, jobId: j.id, dedupeKey: `job:${j.id}` };
    const job = `${j.title} at ${j.company} (${j.score}%)`;
    // One notification per job: the most important reason wins.
    if (j.score >= p.highMatchThreshold) {
      alerts.push({ n: { ...base, type: "high_match", title: `${j.score}% match: ${j.title}` }, score: j.score, job });
    } else if (j.max != null && j.max >= p.highSalaryLpa && j.salaryType === "advertised" && j.score >= 50) {
      alerts.push({ n: { ...base, type: "high_salary", title: `₹${p.highSalaryLpa} LPA+ role: ${j.title}` }, score: j.score, job });
    } else if (p.notifyPreferredCompany && j.preferred && j.score >= 60) {
      alerts.push({ n: { ...base, type: "preferred_company", title: `${j.company} posted: ${j.title}` }, score: j.score, job });
    } else if (p.notifyRemote && j.workMode === "remote" && j.score >= 70) {
      alerts.push({ n: { ...base, type: "remote_match", title: `Remote match: ${j.title}` }, score: j.score, job });
    }
  }
  alerts.sort((a, b) => b.score - a.score || (a.n.jobId ?? 0) - (b.n.jobId ?? 0));
  let count = 0;
  for (const a of alerts.slice(0, MAX_JOB_ALERTS_PER_RUN)) if (await notify(a.n)) count++;
  const rest = alerts.slice(MAX_JOB_ALERTS_PER_RUN);
  if (rest.length) {
    const shown = rest.slice(0, 5).map((a) => a.job);
    const summary = await notify({
      type: "job_digest",
      title: `${rest.length} more matching job${rest.length === 1 ? "" : "s"} found`,
      body: `Best of the rest: ${shown.join("; ")}${rest.length > shown.length ? "; …" : ""}`,
      href: "/jobs?view=new&sort=score&minScore=50",
      dedupeKey: opts.digestKey ?? `digest:${rest.map((a) => a.n.jobId).join(",").slice(0, 180)}`,
    });
    if (summary) count++;
  }
  return count;
}

const CLOSED_STAGES = ["offer", "rejected", "on_hold"];

/** Follow-up and interview reminders. Safe to run often: each reminder is sent once. */
export async function runReminders() {
  const db = await getDb();
  const p = (await getPrefs()).notificationPrefs;
  const now = new Date();
  let count = 0;
  if (p.notifyFollowUps) {
    const due = await db
      .select()
      .from(schema.applications)
      .where(and(isNotNull(schema.applications.nextFollowUpAt), lte(schema.applications.nextFollowUpAt, now), notInArray(schema.applications.stage, CLOSED_STAGES)));
    for (const a of due) {
      const day = a.nextFollowUpAt!.toISOString().slice(0, 10);
      if (
        await notify({
          type: "follow_up",
          title: `Follow up: ${a.position} at ${a.companyName}`,
          body: a.recruiterName ? `Recruiter: ${a.recruiterName}${a.recruiterEmail ? ` <${a.recruiterEmail}>` : ""}` : "Follow-up date reached.",
          href: `/tracker?app=${a.id}`,
          applicationId: a.id,
          dedupeKey: `followup:${a.id}:${day}`,
        })
      )
        count++;
    }
  }
  if (p.notifyInterviews) {
    const horizon = new Date(now.getTime() + p.interviewLeadHours * 3600000);
    const upcoming = await db
      .select({ i: schema.interviews, a: schema.applications })
      .from(schema.interviews)
      .innerJoin(schema.applications, eq(schema.applications.id, schema.interviews.applicationId))
      .where(and(gte(schema.interviews.scheduledAt, now), lte(schema.interviews.scheduledAt, horizon), sql`coalesce(${schema.interviews.outcome}, 'pending') = 'pending'`));
    for (const { i, a } of upcoming) {
      const when = i.scheduledAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
      if (
        await notify({
          type: "interview",
          title: `Interview ${when}: ${a.position} at ${a.companyName}`,
          body: [i.round, i.mode, i.locationOrLink].filter(Boolean).join(" · "),
          href: `/tracker?app=${a.id}`,
          applicationId: a.id,
          dedupeKey: `interview:${i.id}:${i.scheduledAt.toISOString()}`,
        })
      )
        count++;
    }
  }
  return count;
}

export async function unreadCount() {
  const db = await getDb();
  const [r] = await db.select({ c: sql<number>`count(*)::int` }).from(schema.notifications).where(isNull(schema.notifications.readAt));
  return r?.c ?? 0;
}
