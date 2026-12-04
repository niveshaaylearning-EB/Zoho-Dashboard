"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { requireAuth } from "@/lib/auth";
import { aiConfigured } from "@/lib/ai/client";
import { analyzeJobs } from "@/lib/matching";
import { fail, str, type ActionResult } from "@/lib/action-result";
import { importJobs, NeedsPasteError, parseJobsCsv, postingFromText, readPostingFromUrl } from "@/lib/import";
import { politeFetch } from "@/lib/sources/http";
import { extractJobPostings } from "@/lib/sources/jsonld";
import { parseDate } from "@/lib/parse/normalize";

function revalidateJobs(id?: number) {
  revalidatePath("/", "layout");
  if (id) revalidatePath(`/jobs/${id}`);
}

export async function toggleSaveJob(jobId: number): Promise<ActionResult<{ saved: boolean }>> {
  await requireAuth();
  try {
    const db = await getDb();
    const existing = await db.select().from(schema.savedJobs).where(eq(schema.savedJobs.jobId, jobId));
    if (existing.length) {
      await db.delete(schema.savedJobs).where(eq(schema.savedJobs.jobId, jobId));
      await db.update(schema.jobs).set({ userStatus: "new" }).where(and(eq(schema.jobs.id, jobId), eq(schema.jobs.userStatus, "saved")));
    } else {
      await db.insert(schema.savedJobs).values({ jobId }).onConflictDoNothing();
      await db.update(schema.jobs).set({ userStatus: "saved" }).where(and(eq(schema.jobs.id, jobId), eq(schema.jobs.userStatus, "new")));
    }
    revalidateJobs(jobId);
    return { ok: true, saved: !existing.length };
  } catch (err) {
    return fail(err);
  }
}

export async function setJobRejected(jobId: number, rejected: boolean): Promise<ActionResult> {
  await requireAuth();
  try {
    const db = await getDb();
    await db.update(schema.jobs).set({ userStatus: rejected ? "rejected" : "new", updatedAt: new Date() }).where(eq(schema.jobs.id, jobId));
    revalidateJobs(jobId);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

export async function saveJobNotes(jobId: number, notes: string): Promise<ActionResult> {
  await requireAuth();
  try {
    const db = await getDb();
    await db.update(schema.jobs).set({ notes, updatedAt: new Date() }).where(eq(schema.jobs.id, jobId));
    revalidatePath(`/jobs/${jobId}`);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

export async function deleteJob(jobId: number): Promise<ActionResult> {
  await requireAuth();
  try {
    const db = await getDb();
    await db.delete(schema.jobs).where(eq(schema.jobs.id, jobId));
    revalidateJobs();
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

export async function reanalyzeJob(jobId: number): Promise<ActionResult<{ method: string }>> {
  await requireAuth();
  try {
    if (!aiConfigured()) {
      await analyzeJobs([jobId], { useAi: false });
      revalidateJobs(jobId);
      return { ok: false, error: "AI is not configured (ANTHROPIC_API_KEY). The rule-based score was refreshed instead." };
    }
    const out = await analyzeJobs([jobId], { useAi: true, force: true, maxAi: 1 });
    revalidateJobs(jobId);
    if (out.aiFailures) return { ok: false, error: `AI analysis failed: ${out.aiErrors[0] ?? "unknown error"}. Rule-based score kept.` };
    return { ok: true, method: "ai" };
  } catch (err) {
    return fail(err);
  }
}

/** Re-check whether a posting is still live. Uses one polite request to the original URL. */
export async function checkJobStillOpen(jobId: number): Promise<ActionResult<{ status: string; detail: string }>> {
  await requireAuth();
  try {
    const db = await getDb();
    const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, jobId));
    if (!job) return { ok: false, error: "Job not found" };
    let status = job.status;
    let detail = "";
    try {
      const res = await politeFetch(job.sourceUrl, { headers: { Accept: "text/html" }, timeoutMs: 15000 });
      if (res.status === 404 || res.status === 410) {
        status = "closed";
        detail = `Posting returned HTTP ${res.status}.`;
      } else if (res.ok) {
        const html = await res.text();
        const p = extractJobPostings(html)[0];
        const validThrough = p ? parseDate(p.validThrough) : null;
        if (validThrough && validThrough < new Date()) {
          status = "closed";
          detail = `Posting expired on ${validThrough.toDateString()}.`;
        } else if (/no longer (accepting|available)|position (has been )?filled|job (has )?expired|this job is closed/i.test(html.slice(0, 200000))) {
          status = "closed";
          detail = "Page says the job is closed.";
        } else {
          status = "open";
          detail = "Page is reachable and doesn't indicate closure.";
        }
      } else {
        detail = `Could not verify (HTTP ${res.status}; the site may block automated checks). Status unchanged.`;
      }
    } catch (err) {
      detail = `Could not reach the page: ${(err as Error).message}. Status unchanged.`;
    }
    await db.update(schema.jobs).set({ status, statusCheckedAt: new Date() }).where(eq(schema.jobs.id, jobId));
    revalidateJobs(jobId);
    return { ok: true, status, detail };
  } catch (err) {
    return fail(err);
  }
}

export type ImportResult = ActionResult<{ jobId?: number; duplicate?: boolean; message: string }> | { ok: false; needsPaste: true; error: string };

/** Import one posting from a URL, or from pasted text when the page can't be read automatically. */
export async function importJobFromUrl(formData: FormData): Promise<ImportResult> {
  await requireAuth();
  const url = str(formData.get("url"));
  const text = str(formData.get("text"));
  if (!/^https?:\/\//i.test(url)) return { ok: false, error: "Enter the original job posting URL (https://…). Every job needs its real source link." };
  try {
    let raw;
    if (text) {
      raw = await postingFromText(url, text, {
        title: str(formData.get("title")),
        company: str(formData.get("company")),
        location: str(formData.get("location")),
        salary: str(formData.get("salary")),
      });
    } else {
      try {
        raw = await readPostingFromUrl(url);
      } catch (err) {
        if (err instanceof NeedsPasteError) return { ok: false, needsPaste: true, error: err.message };
        throw err;
      }
    }
    const stats = await importJobs([raw]);
    revalidateJobs();
    if (stats.newIds.length) return { ok: true, jobId: stats.newIds[0], message: "Job imported and analysed." };
    if (stats.rejected) return { ok: false, error: `Not imported: ${Object.keys(stats.rejectReasons).join(", ")}.` };
    const db = await getDb();
    const [existing] = await db.select({ id: schema.jobs.id }).from(schema.jobs).where(eq(schema.jobs.sourceUrl, raw.sourceUrl));
    return { ok: true, duplicate: true, jobId: existing?.id, message: "This job is already in your database (duplicate)." };
  } catch (err) {
    return fail(err);
  }
}

/** Manually add a job with all fields typed in. */
export async function addManualJob(formData: FormData): Promise<ActionResult<{ jobId?: number; message: string }>> {
  await requireAuth();
  const url = str(formData.get("url"));
  if (!/^https?:\/\//i.test(url)) return { ok: false, error: "A source URL (https://…) is required for every job." };
  const title = str(formData.get("title"));
  const company = str(formData.get("company"));
  if (!title || !company) return { ok: false, error: "Title and company are required." };
  try {
    const stats = await importJobs([
      {
        title,
        companyName: company,
        sourceUrl: url,
        locationRaw: str(formData.get("location")) || null,
        salaryText: str(formData.get("salary")) || null,
        experienceText: str(formData.get("experience")) || null,
        workModeHint: str(formData.get("workMode")) || null,
        employmentType: str(formData.get("employmentType")) || null,
        description: str(formData.get("description")),
        postedAt: parseDate(str(formData.get("postedAt"))),
        raw: { import: "manual" },
      },
    ]);
    revalidateJobs();
    if (stats.newIds.length) return { ok: true, jobId: stats.newIds[0], message: "Job added." };
    return { ok: false, error: stats.rejected ? `Not added: ${Object.keys(stats.rejectReasons).join(", ")}` : "This job already exists (duplicate)." };
  } catch (err) {
    return fail(err);
  }
}

export async function importJobsCsv(formData: FormData): Promise<ActionResult<{ message: string }>> {
  await requireAuth();
  const file = formData.get("file");
  if (!(file instanceof File) || !file.size) return { ok: false, error: "Choose a CSV file." };
  try {
    const { jobs, errors } = parseJobsCsv(await file.text());
    if (!jobs.length) return { ok: false, error: errors[0] ?? "No valid rows found." };
    const s = await importJobs(jobs);
    revalidateJobs();
    return {
      ok: true,
      message: `${s.newIds.length} imported, ${s.duplicates + s.updated} duplicates/updates, ${s.rejected} rejected${errors.length ? `, ${errors.length} row error(s): ${errors.slice(0, 2).join("; ")}` : ""}.`,
    };
  } catch (err) {
    return fail(err);
  }
}
