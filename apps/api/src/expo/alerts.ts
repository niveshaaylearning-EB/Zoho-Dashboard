import { and, eq, gte, inArray, isNotNull, lte } from "drizzle-orm";
import { db, expoEvents, expoNotifications, expoEventUpdates } from "@crm/db";
import { env } from "../config/env.js";
import { sendEmail } from "../integrations/authMessaging.js";
import { addDays, todayIst } from "./util.js";
import type { ExpoConfig } from "./settings.js";

/**
 * Expo alerts (blueprint §18). In-app first; the urgent kinds are also emailed to the admin when
 * enabled in Settings. Each alert has a dedupe key, so the same unchanged event never alerts twice.
 */
const ACTIVE_PIPELINE = ["SHORTLISTED", "ORGANIZER_CONTACTED", "PROPOSAL_RECEIVED", "APPROVED", "BOOKED"];
const EMAILED_TYPES = new Set(["high_priority", "status", "deadline", "change"]);

async function notify(cfg: ExpoConfig, n: { eventId: string | null; type: string; title: string; body: string; dedupeKey: string }) {
  const inserted = await db.insert(expoNotifications).values(n).onConflictDoNothing().returning();
  if (!inserted.length || !cfg.alerts.email || !EMAILED_TYPES.has(n.type)) return;
  const link = n.eventId ? `${env.WEB_ORIGIN}/expo/events/${n.eventId}` : `${env.WEB_ORIGIN}/expo`;
  sendEmail(env.ADMIN_EMAIL, `Expo: ${n.title}`, `${n.body}\n\nOpen in the app: ${link}`)
    .then(() => db.update(expoNotifications).set({ emailedAt: new Date() }).where(eq(expoNotifications.id, inserted[0].id)))
    .catch((err) => console.error("[expo] alert email failed:", err));
}

function line(e: typeof expoEvents.$inferSelect): string {
  const when = e.startDate ? `${e.startDate}${e.endDate && e.endDate !== e.startDate ? ` to ${e.endDate}` : ""}` : "date not confirmed";
  const s = e.scores as { equity?: { score: number }; aif?: { score: number }; distribution?: { score: number } } | null;
  const scores = s ? ` · Equity Basket ${s.equity?.score ?? "-"}, AIF ${s.aif?.score ?? "-"}, Distribution ${s.distribution?.score ?? "-"}` : "";
  return `${e.name} — ${when}, ${e.city ?? "city unknown"}${scores}`;
}

/** Alerts that follow from a new event or from changes just recorded on one. */
export async function notifyForEvent(eventId: string, cfg: ExpoConfig, changes: { changeType: string; field: string; newValue?: string | null; needsReview?: boolean | null }[], isNew = false) {
  const [e] = await db.select().from(expoEvents).where(eq(expoEvents.id, eventId)).limit(1);
  if (!e) return;
  const s = e.scores as { aif?: { score: number }; distribution?: { score: number } } | null;
  const verified = ["VERIFIED", "DATE_CONFIRMED"].includes(e.verificationStatus);
  const rec = e.recommendation as { verdict?: string; nextAction?: string } | null;
  const summary = `${line(e)}\nRecommendation: ${rec?.verdict ?? "-"} — ${rec?.nextAction ?? ""}\nSource: ${e.officialUrl ?? "see event"}`;

  if (verified && (e.overallScore ?? 0) >= cfg.alerts.highScore) {
    await notify(cfg, { eventId, type: "high_priority", title: `High-priority event: ${e.name}`, body: summary, dedupeKey: `high:${eventId}` });
  }
  if ((s?.aif?.score ?? 0) >= cfg.alerts.strongProduct) {
    await notify(cfg, { eventId, type: "aif", title: `AIF opportunity: ${e.name}`, body: summary, dedupeKey: `aif:${eventId}` });
  }
  if ((s?.distribution?.score ?? 0) >= cfg.alerts.strongProduct) {
    await notify(cfg, { eventId, type: "distribution", title: `Distributor opportunity: ${e.name}`, body: summary, dedupeKey: `dist:${eventId}` });
  }
  if (isNew) return;
  for (const c of changes) {
    if (c.needsReview) continue;
    const key = `${c.field}:${c.newValue}`;
    if (c.changeType === "status" && ["cancelled", "postponed"].includes(String(c.newValue))) {
      await notify(cfg, { eventId, type: "status", title: `Event ${c.newValue}: ${e.name}`, body: summary, dedupeKey: `status:${eventId}:${key}` });
    } else if ((c.changeType === "date_change" || c.changeType === "venue_change") && ACTIVE_PIPELINE.includes(e.pipelineStatus)) {
      await notify(cfg, { eventId, type: "change", title: `Changed (${c.field}): ${e.name}`, body: `${c.field} is now "${c.newValue}".\n${summary}`, dedupeKey: `change:${eventId}:${key}` });
    } else if (c.changeType === "commercial") {
      await notify(cfg, { eventId, type: "commercial", title: `New ${c.field.replace("Url", "")} opportunity: ${e.name}`, body: `${c.newValue}\n${summary}`, dedupeKey: `commercial:${eventId}:${key}` });
    }
  }
}

/** Daily: registration deadlines soon, and shortlisted events coming up. */
export async function deadlineAndUpcomingAlerts(cfg: ExpoConfig) {
  const today = todayIst();
  const deadlineSoon = await db
    .select()
    .from(expoEvents)
    .where(and(isNotNull(expoEvents.registrationDeadline), gte(expoEvents.registrationDeadline, today), lte(expoEvents.registrationDeadline, addDays(today, cfg.alerts.deadlineDays))));
  for (const e of deadlineSoon) {
    await notify(cfg, { eventId: e.id, type: "deadline", title: `Registration closes ${e.registrationDeadline}: ${e.name}`, body: line(e), dedupeKey: `deadline:${e.id}:${e.registrationDeadline}` });
  }
  const soon = await db
    .select()
    .from(expoEvents)
    .where(and(inArray(expoEvents.pipelineStatus, ACTIVE_PIPELINE), isNotNull(expoEvents.startDate), gte(expoEvents.startDate, today), lte(expoEvents.startDate, addDays(today, cfg.alerts.soonDays))));
  for (const e of soon) {
    await notify(cfg, { eventId: e.id, type: "upcoming", title: `Within ${cfg.alerts.soonDays} days: ${e.name}`, body: line(e), dedupeKey: `soon:${e.id}:${e.startDate}` });
  }
  return { deadlines: deadlineSoon.length, upcoming: soon.length };
}

