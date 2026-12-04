"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { requireAuth } from "@/lib/auth";
import { APPLICATION_STAGES, STAGE_ORDER } from "@/lib/defaults-data";
import { fail, optDate, optNum, optStr, str, type ActionResult } from "@/lib/action-result";

const VALID = new Set<string>(APPLICATION_STAGES.map((s) => s.key));

function revalidateTracker(jobId?: number | null) {
  revalidatePath("/tracker");
  revalidatePath("/");
  if (jobId) revalidatePath(`/jobs/${jobId}`);
}

async function syncJobStatus(jobId: number | null, stage: string) {
  if (!jobId) return;
  const db = await getDb();
  if ((STAGE_ORDER[stage] ?? 0) >= STAGE_ORDER.applied && stage !== "on_hold") {
    await db.update(schema.jobs).set({ userStatus: "applied" }).where(eq(schema.jobs.id, jobId));
  }
}

/** Create (or return the existing) tracker card for a discovered job. */
export async function trackJob(jobId: number, stage = "interested"): Promise<ActionResult<{ applicationId: number; existed: boolean }>> {
  await requireAuth();
  try {
    if (!VALID.has(stage)) return { ok: false, error: "Invalid stage" };
    const db = await getDb();
    const [existing] = await db.select().from(schema.applications).where(eq(schema.applications.jobId, jobId));
    if (existing) {
      if ((STAGE_ORDER[stage] ?? 0) > (STAGE_ORDER[existing.stage] ?? 0) && existing.stage !== "rejected") {
        await moveApplication(existing.id, stage);
      }
      return { ok: true, applicationId: existing.id, existed: true };
    }
    const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, jobId));
    if (!job) return { ok: false, error: "Job not found" };
    const [app] = await db
      .insert(schema.applications)
      .values({
        jobId,
        companyName: job.companyName,
        position: job.title,
        stage,
        source: job.sourceName,
        jobUrl: job.applyUrl ?? job.sourceUrl,
        appliedAt: stage === "applied" ? new Date() : null,
        sortOrder: Date.now(),
      })
      .returning();
    await db.insert(schema.applicationEvents).values({ applicationId: app.id, fromStage: null, toStage: stage });
    await db.insert(schema.savedJobs).values({ jobId }).onConflictDoNothing();
    await syncJobStatus(jobId, stage);
    revalidateTracker(jobId);
    return { ok: true, applicationId: app.id, existed: false };
  } catch (err) {
    return fail(err);
  }
}

export async function moveApplication(id: number, stage: string, sortOrder?: number): Promise<ActionResult> {
  await requireAuth();
  try {
    if (!VALID.has(stage)) return { ok: false, error: "Invalid stage" };
    const db = await getDb();
    const [app] = await db.select().from(schema.applications).where(eq(schema.applications.id, id));
    if (!app) return { ok: false, error: "Application not found" };
    const patch: Partial<typeof schema.applications.$inferInsert> = { stage, updatedAt: new Date() };
    if (sortOrder != null) patch.sortOrder = sortOrder;
    if (!app.appliedAt && (STAGE_ORDER[stage] ?? 0) >= STAGE_ORDER.applied && STAGE_ORDER[stage] <= STAGE_ORDER.offer) patch.appliedAt = new Date();
    await db.update(schema.applications).set(patch).where(eq(schema.applications.id, id));
    if (app.stage !== stage) await db.insert(schema.applicationEvents).values({ applicationId: id, fromStage: app.stage, toStage: stage });
    await syncJobStatus(app.jobId, stage);
    revalidateTracker(app.jobId);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

function appFields(fd: FormData) {
  return {
    companyName: str(fd.get("companyName")),
    position: str(fd.get("position")),
    appliedAt: optDate(fd.get("appliedAt")),
    source: optStr(fd.get("source")),
    jobUrl: optStr(fd.get("jobUrl")),
    salaryOffered: optStr(fd.get("salaryOffered")),
    recruiterName: optStr(fd.get("recruiterName")),
    recruiterEmail: optStr(fd.get("recruiterEmail")),
    recruiterPhone: optStr(fd.get("recruiterPhone")),
    nextFollowUpAt: optDate(fd.get("nextFollowUpAt")),
    notes: optStr(fd.get("notes")),
    resumeId: optNum(fd.get("resumeId")),
    resumeVersion: optStr(fd.get("resumeVersion")),
  };
}

export async function saveApplication(formData: FormData): Promise<ActionResult<{ id: number }>> {
  await requireAuth();
  try {
    const db = await getDb();
    const id = optNum(formData.get("id"));
    const stage = str(formData.get("stage")) || "interested";
    if (!VALID.has(stage)) return { ok: false, error: "Invalid stage" };
    const f = appFields(formData);
    if (!f.companyName || !f.position) return { ok: false, error: "Company and position are required." };
    if (f.recruiterEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.recruiterEmail)) return { ok: false, error: "Recruiter email looks invalid." };
    if (f.resumeId && !f.resumeVersion) {
      const [r] = await db.select({ name: schema.resumes.name }).from(schema.resumes).where(eq(schema.resumes.id, f.resumeId));
      f.resumeVersion = r?.name ?? null;
    }
    if (id) {
      const [prev] = await db.select().from(schema.applications).where(eq(schema.applications.id, id));
      if (!prev) return { ok: false, error: "Application not found" };
      await db.update(schema.applications).set({ ...f, updatedAt: new Date() }).where(eq(schema.applications.id, id));
      if (prev.stage !== stage) await moveApplication(id, stage);
      revalidateTracker(prev.jobId);
      return { ok: true, id };
    }
    const [app] = await db
      .insert(schema.applications)
      .values({ ...f, stage, sortOrder: Date.now(), appliedAt: f.appliedAt ?? (stage === "applied" ? new Date() : null) })
      .returning();
    await db.insert(schema.applicationEvents).values({ applicationId: app.id, toStage: stage });
    revalidateTracker();
    return { ok: true, id: app.id };
  } catch (err) {
    return fail(err);
  }
}

export async function deleteApplication(id: number): Promise<ActionResult> {
  await requireAuth();
  try {
    const db = await getDb();
    await db.delete(schema.applications).where(eq(schema.applications.id, id));
    revalidateTracker();
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

export async function saveInterview(formData: FormData): Promise<ActionResult> {
  await requireAuth();
  try {
    const db = await getDb();
    const id = optNum(formData.get("id"));
    const applicationId = optNum(formData.get("applicationId"));
    const scheduledAt = optDate(formData.get("scheduledAt"));
    if (!applicationId || !scheduledAt) return { ok: false, error: "Interview date/time is required." };
    const values = {
      applicationId,
      scheduledAt,
      round: str(formData.get("round")) || "Interview",
      mode: optStr(formData.get("mode")),
      locationOrLink: optStr(formData.get("locationOrLink")),
      interviewer: optStr(formData.get("interviewer")),
      notes: optStr(formData.get("notes")),
      outcome: optStr(formData.get("outcome")) ?? "pending",
    };
    if (id) await db.update(schema.interviews).set(values).where(eq(schema.interviews.id, id));
    else await db.insert(schema.interviews).values(values);
    // Moving the card along when an interview is booked keeps the board honest.
    const [app] = await db.select().from(schema.applications).where(eq(schema.applications.id, applicationId));
    if (app && (STAGE_ORDER[app.stage] ?? 0) < STAGE_ORDER.first_interview && !["rejected", "on_hold"].includes(app.stage)) {
      await moveApplication(applicationId, "first_interview");
    }
    revalidateTracker(app?.jobId);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

export async function deleteInterview(id: number): Promise<ActionResult> {
  await requireAuth();
  try {
    const db = await getDb();
    await db.delete(schema.interviews).where(eq(schema.interviews.id, id));
    revalidateTracker();
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}
