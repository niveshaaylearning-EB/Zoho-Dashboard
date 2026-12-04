"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { requireAuth } from "@/lib/auth";
import { aiConfigured } from "@/lib/ai/client";
import { fail, optNum, str, type ActionResult } from "@/lib/action-result";
import { compareResumeToJob, extractResumeText, generateCoverLetter, generateTailoredResume, keywordGap, reviewResume } from "@/lib/resume";
import { getProfile } from "@/lib/settings";
import { RESUME_TRACKS } from "@/lib/defaults-data";

const MAX_BYTES = 5 * 1024 * 1024;
const TRACKS = new Set<string>(RESUME_TRACKS.map((t) => t.key));
const AI_MISSING = "AI is not configured. Set ANTHROPIC_API_KEY on the server to generate documents.";

export async function uploadResume(formData: FormData): Promise<ActionResult<{ id: number }>> {
  await requireAuth();
  try {
    const file = formData.get("file");
    if (!(file instanceof File) || !file.size) return { ok: false, error: "Choose a PDF or DOCX file." };
    if (file.size > MAX_BYTES) return { ok: false, error: "File is larger than 5 MB." };
    const buf = Buffer.from(await file.arrayBuffer());
    const text = await extractResumeText(buf, file.name, file.type);
    if (text.length < 100) return { ok: false, error: "Couldn't read enough text from this file (scanned image PDFs aren't supported). Try a DOCX or a text-based PDF." };
    const track = str(formData.get("track"));
    const db = await getDb();
    const [row] = await db
      .insert(schema.resumes)
      .values({
        name: str(formData.get("name")) || file.name.replace(/\.[^.]+$/, ""),
        track: TRACKS.has(track) ? track : "general",
        fileName: file.name,
        mimeType: file.type || null,
        fileData: buf,
        text,
      })
      .returning({ id: schema.resumes.id });
    revalidatePath("/resumes");
    return { ok: true, id: row.id };
  } catch (err) {
    return fail(err);
  }
}

export async function updateResumeMeta(id: number, patch: { name?: string; track?: string; isDefault?: boolean }): Promise<ActionResult> {
  await requireAuth();
  try {
    const db = await getDb();
    if (patch.track && !TRACKS.has(patch.track)) return { ok: false, error: "Unknown track" };
    if (patch.isDefault) await db.update(schema.resumes).set({ isDefault: false });
    await db
      .update(schema.resumes)
      .set({ ...(patch.name ? { name: patch.name } : {}), ...(patch.track ? { track: patch.track } : {}), ...(patch.isDefault != null ? { isDefault: patch.isDefault } : {}) })
      .where(eq(schema.resumes.id, id));
    revalidatePath("/resumes");
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

export async function deleteResume(id: number): Promise<ActionResult> {
  await requireAuth();
  try {
    const db = await getDb();
    await db.delete(schema.resumes).where(eq(schema.resumes.id, id));
    revalidatePath("/resumes");
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

export async function runResumeReview(id: number): Promise<ActionResult> {
  await requireAuth();
  if (!aiConfigured()) return { ok: false, error: AI_MISSING };
  try {
    const db = await getDb();
    const [resume] = await db.select().from(schema.resumes).where(eq(schema.resumes.id, id));
    if (!resume) return { ok: false, error: "Resume not found" };
    const { review, model } = await reviewResume(resume, await getProfile());
    await db.update(schema.resumes).set({ analysis: { ...review, model, at: new Date().toISOString() } }).where(eq(schema.resumes.id, id));
    revalidatePath("/resumes");
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

async function loadPair(resumeId: number | null, jobId: number) {
  const db = await getDb();
  const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, jobId));
  if (!job) throw new Error("Job not found");
  let resume = null;
  if (resumeId) [resume] = await db.select().from(schema.resumes).where(eq(schema.resumes.id, resumeId));
  return { job, resume: resume ?? null };
}

export async function compareResume(resumeId: number, jobId: number) {
  await requireAuth();
  try {
    const { job, resume } = await loadPair(resumeId, jobId);
    if (!resume) return { ok: false as const, error: "Resume not found" };
    const gap = keywordGap(resume.text, job);
    if (!aiConfigured()) return { ok: true as const, gap, ai: null, note: "Keyword analysis only — set ANTHROPIC_API_KEY for AI suggestions." };
    const { compare } = await compareResumeToJob(resume, job);
    return { ok: true as const, gap, ai: compare, note: null };
  } catch (err) {
    return fail(err);
  }
}

export async function generateDocument(formData: FormData): Promise<ActionResult<{ documentId: number }>> {
  await requireAuth();
  if (!aiConfigured()) return { ok: false, error: AI_MISSING };
  try {
    const kind = str(formData.get("kind"));
    const jobId = optNum(formData.get("jobId"));
    const resumeId = optNum(formData.get("resumeId"));
    if (!jobId) return { ok: false, error: "Missing job" };
    if (kind !== "tailored_resume" && kind !== "cover_letter") return { ok: false, error: "Unknown document type" };
    const { job, resume } = await loadPair(resumeId, jobId);
    if (kind === "tailored_resume" && !resume) return { ok: false, error: "Upload a resume in Resume Studio first, then pick it here." };
    const profile = await getProfile();
    const { text, model } = kind === "tailored_resume" ? await generateTailoredResume(resume!, job, profile) : await generateCoverLetter(resume, job, profile);
    const db = await getDb();
    const [app] = await db.select({ id: schema.applications.id }).from(schema.applications).where(eq(schema.applications.jobId, jobId));
    const [doc] = await db
      .insert(schema.generatedDocuments)
      .values({
        kind,
        jobId,
        resumeId: resume?.id ?? null,
        applicationId: app?.id ?? null,
        title: `${kind === "tailored_resume" ? "Resume" : "Cover letter"} — ${job.title} at ${job.companyName}`,
        content: text,
        model,
        meta: { resumeName: resume?.name ?? null },
      })
      .returning({ id: schema.generatedDocuments.id });
    if (app && kind === "tailored_resume") {
      await db
        .update(schema.applications)
        .set({ resumeVersion: `Tailored #${doc.id} (from ${resume!.name})`, resumeId: resume!.id })
        .where(eq(schema.applications.id, app.id));
    }
    revalidatePath(`/jobs/${jobId}`);
    revalidatePath("/resumes");
    return { ok: true, documentId: doc.id };
  } catch (err) {
    return fail(err);
  }
}

export async function updateDocument(id: number, content: string): Promise<ActionResult> {
  await requireAuth();
  try {
    const db = await getDb();
    await db.update(schema.generatedDocuments).set({ content }).where(eq(schema.generatedDocuments.id, id));
    revalidatePath("/resumes");
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

export async function deleteDocument(id: number): Promise<ActionResult> {
  await requireAuth();
  try {
    const db = await getDb();
    await db.delete(schema.generatedDocuments).where(eq(schema.generatedDocuments.id, id));
    revalidatePath("/resumes");
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}
