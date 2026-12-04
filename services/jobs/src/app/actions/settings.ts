"use server";

import { revalidatePath } from "next/cache";
import { eq, inArray, notInArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { NotificationPrefs, ScoringWeights, WorkHistoryItem } from "@/db/schema";
import { requireAuth } from "@/lib/auth";
import { analyzeJobs, reweightAllMatches } from "@/lib/matching";
import { channelStatus, sendEmail, sendTelegram, sendWhatsApp } from "@/lib/notify";
import { fail, lines, optNum, str, type ActionResult } from "@/lib/action-result";
import { getPrefs } from "@/lib/settings";
import { restoreBackup } from "@/lib/backup";

export async function saveProfile(formData: FormData): Promise<ActionResult> {
  await requireAuth();
  try {
    const db = await getDb();
    let workHistory: WorkHistoryItem[] = [];
    try {
      workHistory = JSON.parse(str(formData.get("workHistory")) || "[]");
    } catch {
      return { ok: false, error: "Work history could not be read." };
    }
    workHistory = workHistory
      .filter((w) => w.title?.trim() || w.company?.trim())
      .map((w) => ({ title: w.title.trim(), company: w.company.trim(), period: w.period?.trim() || undefined, highlights: (w.highlights ?? []).map((h) => h.trim()).filter(Boolean) }));
    const years = optNum(formData.get("experienceYears"));
    if (years == null || years < 0 || years > 50) return { ok: false, error: "Experience must be a number of years." };
    await db
      .update(schema.candidateProfile)
      .set({
        fullName: str(formData.get("fullName")),
        headline: str(formData.get("headline")),
        email: str(formData.get("email")),
        phone: str(formData.get("phone")),
        currentLocation: str(formData.get("currentLocation")),
        experienceYears: years,
        education: str(formData.get("education")),
        summary: str(formData.get("summary")),
        skills: lines(formData.get("skills")),
        certifications: lines(formData.get("certifications")),
        industries: lines(formData.get("industries")),
        noticePeriod: str(formData.get("noticePeriod")),
        openToRelocation: formData.get("openToRelocation") === "on",
        currentCtcLpa: optNum(formData.get("currentCtcLpa")),
        workHistory,
        updatedAt: new Date(),
      })
      .where(eq(schema.candidateProfile.id, 1));
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

export async function savePreferences(formData: FormData): Promise<ActionResult> {
  await requireAuth();
  try {
    const db = await getDb();
    const n = (k: string, d: number) => optNum(formData.get(k)) ?? d;
    const prefs = await getPrefs();
    const workModes = ["remote", "hybrid", "office"].filter((m) => formData.get(`mode_${m}`) === "on");
    const employmentTypes = ["full-time", "contract", "part-time"].filter((m) => formData.get(`type_${m}`) === "on");
    if (!workModes.length) return { ok: false, error: "Select at least one work mode." };
    await db
      .update(schema.searchPreferences)
      .set({
        minMonthlySalary: n("minMonthlySalary", prefs.minMonthlySalary),
        idealMonthlyMin: n("idealMonthlyMin", prefs.idealMonthlyMin),
        idealMonthlyMax: n("idealMonthlyMax", prefs.idealMonthlyMax),
        preferredLpaMin: n("preferredLpaMin", prefs.preferredLpaMin),
        preferredLpaMax: n("preferredLpaMax", prefs.preferredLpaMax),
        highPayingLpa: n("highPayingLpa", prefs.highPayingLpa),
        experienceMin: n("experienceMin", prefs.experienceMin),
        experienceMax: n("experienceMax", prefs.experienceMax),
        workModes,
        employmentTypes: employmentTypes.length ? employmentTypes : ["full-time"],
        preferredLocations: lines(formData.get("preferredLocations")),
        additionalLocations: lines(formData.get("additionalLocations")),
        industries: lines(formData.get("industries")),
        remoteAllIndia: formData.get("remoteAllIndia") === "on",
        internationalRemote: formData.get("internationalRemote") === "on",
        minScoreToKeep: Math.max(0, Math.min(90, n("minScoreToKeep", prefs.minScoreToKeep))),
        updatedAt: new Date(),
      })
      .where(eq(schema.searchPreferences.id, 1));
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

export async function saveScoring(formData: FormData): Promise<ActionResult<{ rescored: number }>> {
  await requireAuth();
  try {
    const db = await getDb();
    const keys: (keyof ScoringWeights)[] = ["experience", "skills", "industry", "responsibilities", "salary", "location"];
    const weights = Object.fromEntries(keys.map((k) => [k, Math.max(0, optNum(formData.get(`w_${k}`)) ?? 0)])) as ScoringWeights;
    if (Object.values(weights).reduce((a, b) => a + b, 0) <= 0) return { ok: false, error: "At least one weight must be above zero." };
    const prefs = await getPrefs();
    await db
      .update(schema.searchPreferences)
      .set({
        scoringWeights: weights,
        aiEnabled: formData.get("aiEnabled") === "on",
        aiMinRuleScore: Math.max(0, Math.min(100, optNum(formData.get("aiMinRuleScore")) ?? prefs.aiMinRuleScore)),
        aiMaxJobsPerScan: Math.max(0, Math.min(500, optNum(formData.get("aiMaxJobsPerScan")) ?? prefs.aiMaxJobsPerScan)),
        updatedAt: new Date(),
      })
      .where(eq(schema.searchPreferences.id, 1));
    const rescored = await reweightAllMatches();
    revalidatePath("/", "layout");
    return { ok: true, rescored };
  } catch (err) {
    return fail(err);
  }
}

/** Re-run rule scoring for every job (e.g. after editing the profile). AI analyses are kept unless `includeAi`. */
export async function rescoreAllJobs(includeAi: boolean): Promise<ActionResult<{ message: string }>> {
  await requireAuth();
  try {
    const db = await getDb();
    const rows = await db
      .select({ id: schema.jobs.id, method: schema.jobMatches.method })
      .from(schema.jobs)
      .leftJoin(schema.jobMatches, eq(schema.jobMatches.jobId, schema.jobs.id))
      .where(eq(schema.jobs.status, "open"));
    const ruleIds = rows.filter((r) => r.method !== "ai").map((r) => r.id);
    const out1 = await analyzeJobs(ruleIds, { useAi: false });
    let msg = `${out1.analyzedRules} job(s) re-scored by rules.`;
    if (includeAi) {
      const prefs = await getPrefs();
      const out2 = await analyzeJobs(
        rows.map((r) => r.id),
        { useAi: true, maxAi: prefs.aiMaxJobsPerScan },
      );
      msg += ` ${out2.analyzedAi} re-analysed by AI${out2.aiFailures ? `, ${out2.aiFailures} AI failure(s): ${out2.aiErrors[0]}` : ""}.`;
    }
    revalidatePath("/", "layout");
    return { ok: true, message: msg };
  } catch (err) {
    return fail(err);
  }
}

export async function saveCategories(payload: { key: string; name: string; titles: string[]; minLpa: number | null; enabled: boolean }[]): Promise<ActionResult> {
  await requireAuth();
  try {
    const db = await getDb();
    const clean = payload
      .map((c, i) => ({
        key: (c.key || c.name).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40),
        name: c.name.trim(),
        titles: c.titles.map((t) => t.trim()).filter(Boolean),
        minLpa: c.minLpa && c.minLpa > 0 ? c.minLpa : null,
        enabled: c.enabled,
        sortOrder: i,
      }))
      .filter((c) => c.key && c.name);
    const keys = clean.map((c) => c.key);
    if (new Set(keys).size !== keys.length) return { ok: false, error: "Category names must be unique." };
    await db.transaction(async (tx) => {
      if (keys.length) await tx.delete(schema.searchCategories).where(notInArray(schema.searchCategories.key, keys));
      else await tx.delete(schema.searchCategories);
      for (const c of clean) {
        await tx.insert(schema.searchCategories).values(c).onConflictDoUpdate({ target: schema.searchCategories.key, set: c });
      }
    });
    revalidatePath("/settings");
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

export async function saveSchedule(formData: FormData): Promise<ActionResult> {
  await requireAuth();
  try {
    const db = await getDb();
    const times = lines(formData.get("scanTimes"))
      .map((t) => t.replace(/\s/g, ""))
      .filter((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t));
    const tz = str(formData.get("timezone")) || "Asia/Kolkata";
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: tz });
    } catch {
      return { ok: false, error: `Unknown timezone "${tz}".` };
    }
    await db
      .update(schema.searchPreferences)
      .set({ schedulerEnabled: formData.get("schedulerEnabled") === "on", scanTimes: Array.from(new Set(times)).sort(), timezone: tz, updatedAt: new Date() })
      .where(eq(schema.searchPreferences.id, 1));
    revalidatePath("/settings");
    revalidatePath("/sources");
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

export async function saveNotificationPrefs(formData: FormData): Promise<ActionResult> {
  await requireAuth();
  try {
    const db = await getDb();
    const b = (k: string) => formData.get(k) === "on";
    const prefs: NotificationPrefs = {
      dashboard: true,
      email: b("email"),
      telegram: b("telegram"),
      whatsapp: b("whatsapp"),
      highMatchThreshold: Math.max(50, Math.min(100, optNum(formData.get("highMatchThreshold")) ?? 85)),
      highSalaryLpa: Math.max(1, optNum(formData.get("highSalaryLpa")) ?? 15),
      notifyRemote: b("notifyRemote"),
      notifyPreferredCompany: b("notifyPreferredCompany"),
      notifyFollowUps: b("notifyFollowUps"),
      notifyInterviews: b("notifyInterviews"),
      interviewLeadHours: Math.max(1, Math.min(168, optNum(formData.get("interviewLeadHours")) ?? 24)),
    };
    await db.update(schema.searchPreferences).set({ notificationPrefs: prefs, updatedAt: new Date() }).where(eq(schema.searchPreferences.id, 1));
    revalidatePath("/settings");
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

export async function testChannel(channel: "email" | "telegram" | "whatsapp"): Promise<ActionResult> {
  await requireAuth();
  const ch = channelStatus();
  if (!ch[channel]) return { ok: false, error: `${channel} is not configured in the server environment.` };
  try {
    const text = "Test message from your Career Command Centre. Notifications are working.";
    if (channel === "email") await sendEmail("[Job Assistant] Test notification", text);
    if (channel === "telegram") await sendTelegram(text);
    if (channel === "whatsapp") await sendWhatsApp(text);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

/* ------------------------------ Notifications ------------------------------ */

export async function markNotificationsRead(ids: number[] | "all"): Promise<ActionResult> {
  await requireAuth();
  try {
    const db = await getDb();
    if (ids === "all") await db.update(schema.notifications).set({ readAt: new Date() }).where(sql`${schema.notifications.readAt} is null`);
    else if (ids.length) await db.update(schema.notifications).set({ readAt: new Date() }).where(inArray(schema.notifications.id, ids));
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

export async function clearReadNotifications(): Promise<ActionResult> {
  await requireAuth();
  try {
    const db = await getDb();
    await db.delete(schema.notifications).where(sql`${schema.notifications.readAt} is not null`);
    revalidatePath("/notifications");
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

/* ---------------------------------- Data ----------------------------------- */

/** Replace all data with a backup file. Validated fully before anything is deleted; runs in one transaction. */
export async function restoreFromBackup(formData: FormData): Promise<ActionResult<{ message: string }>> {
  await requireAuth();
  const file = formData.get("file");
  if (!(file instanceof File) || !file.size) return { ok: false, error: "Choose a backup .json file." };
  if (str(formData.get("confirm")) !== "REPLACE") return { ok: false, error: "Type REPLACE to confirm that all current data will be replaced." };
  try {
    let data: unknown;
    try {
      data = JSON.parse(await file.text());
    } catch {
      return { ok: false, error: "This file is not valid JSON (or was cut off during upload). Nothing was changed." };
    }
    const s = await restoreBackup(data);
    revalidatePath("/", "layout");
    return {
      ok: true,
      message: `Restored ${s.jobs ?? 0} jobs, ${s.applications ?? 0} applications, ${s.resumes ?? 0} resumes, ${s.companies ?? 0} companies and ${s.generatedDocuments ?? 0} documents.`,
    };
  } catch (err) {
    return fail(err);
  }
}

/* --------------------------------- Sources --------------------------------- */

export async function updateSource(key: string, patch: { enabled?: boolean; config?: Record<string, unknown> }): Promise<ActionResult> {
  await requireAuth();
  try {
    const db = await getDb();
    const [src] = await db.select().from(schema.jobSources).where(eq(schema.jobSources.key, key));
    if (!src) return { ok: false, error: "Unknown source" };
    if (src.access === "manual_only" && patch.enabled) return { ok: false, error: `${src.name} has no permitted automated access. Use manual import.` };
    const config = patch.config ? { ...src.config, ...patch.config } : src.config;
    if (Array.isArray(config.feeds)) {
      const bad = (config.feeds as string[]).find((f) => !/^https?:\/\//i.test(f));
      if (bad) return { ok: false, error: `Not a valid feed URL: ${bad}` };
    }
    await db
      .update(schema.jobSources)
      .set({ enabled: patch.enabled ?? src.enabled, config })
      .where(eq(schema.jobSources.key, key));
    revalidatePath("/sources");
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}
