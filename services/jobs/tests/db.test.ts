import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Isolated throwaway database for this test file. Fixtures below exist only here.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobs-test-"));
process.env.PGLITE_DIR = dir;
delete process.env.DATABASE_URL;
delete process.env.ANTHROPIC_API_KEY;

const fixture = (over: Partial<import("@/lib/sources/types").RawJob> = {}) => ({
  title: "Wealth Operations Manager",
  companyName: "Test Broking Pvt Ltd",
  locationRaw: "Mumbai, Maharashtra",
  description:
    "Stock broking firm. Lead the wealth operations team. KYC/AML compliance, client onboarding, MIS reporting, mutual fund and PMS operations, Salesforce CRM. 5-8 years experience. CTC 12-16 LPA.",
  sourceUrl: "https://example.test/jobs/1?utm_source=feed",
  postedAt: new Date(),
  ...over,
});

describe("database pipeline", () => {
  let db: Awaited<ReturnType<typeof import("@/db").getDb>>;
  let schema: typeof import("@/db/schema");

  beforeAll(async () => {
    ({ schema } = await import("@/db"));
    db = await (await import("@/db")).getDb();
  });

  it("migrates and seeds defaults once", async () => {
    const profile = await db.select().from(schema.candidateProfile);
    expect(profile).toHaveLength(1);
    expect(profile[0].experienceYears).toBe(0); // the profile is filled in from Settings, never shipped in code
    expect(profile[0].fullName).toBe("");
    const companies = await db.select().from(schema.companies);
    expect(companies.length).toBe(43); // 29 Indian targets, Paytm's group board, 13 international product companies
    const sources = await db.select().from(schema.jobSources);
    expect(sources.find((s) => s.key === "linkedin")?.access).toBe("manual_only");
    expect((await db.select().from(schema.jobs)).length).toBe(0); // no dummy jobs
  });

  it("ingests, de-duplicates and filters", async () => {
    const { ingestJobs } = await import("@/lib/ingest");
    const stats = await ingestJobs(
      [
        fixture(),
        fixture({ sourceUrl: "https://example.test/jobs/1" }), // same URL after tracking params are stripped
        fixture({ sourceUrl: "https://other.test/x", companyName: "Test Broking Limited", title: "Wealth Operations Mgr" }), // same posting on another site
        fixture({ sourceUrl: "https://example.test/jobs/2", title: "Senior Software Engineer", description: "React and Node" }), // irrelevant
        fixture({ sourceUrl: "https://example.test/jobs/3", locationRaw: "London, United Kingdom" }), // outside India
        fixture({ sourceUrl: "" }), // no URL — never stored
      ],
      "manual",
      "Test",
    );
    expect(stats.newIds).toHaveLength(1);
    expect(stats.duplicates).toBe(2);
    expect(stats.filtered).toBe(1);
    expect(stats.rejected).toBe(2);
    const [job] = await db.select().from(schema.jobs);
    expect(job.sourceUrl).toBe("https://example.test/jobs/1");
    expect(job.city).toBe("Mumbai");
    expect(job.salaryMinLpa).toBe(12);
    expect(job.salaryMaxLpa).toBe(16);
    expect(job.salaryType).toBe("advertised");
    expect(job.experienceMin).toBe(5);
    expect(job.companyId).not.toBeNull();

    // Re-ingesting the same URL updates rather than duplicates.
    const again = await ingestJobs([fixture()], "manual", "Test");
    expect(again.newIds).toHaveLength(0);
    expect(again.updated).toBe(1);
  });

  it("scores with rules when AI is not configured and notifies high matches once", async () => {
    const { analyzeJobs } = await import("@/lib/matching");
    const { notifyForJobs } = await import("@/lib/notify");
    // A filled-in profile, as after the owner completes Settings (fictional person).
    const { TEST_PROFILE, TEST_PREFERENCES } = await import("./fixtures/profile");
    await db.update(schema.candidateProfile).set(TEST_PROFILE).where(eq(schema.candidateProfile.id, 1));
    await db.update(schema.searchPreferences).set(TEST_PREFERENCES).where(eq(schema.searchPreferences.id, 1));
    const ids = (await db.select({ id: schema.jobs.id }).from(schema.jobs)).map((r) => r.id);
    const out = await analyzeJobs(ids);
    expect(out.analyzedAi).toBe(0);
    expect(out.analyzedRules).toBe(1);
    const [m] = await db.select().from(schema.jobMatches);
    expect(m.method).toBe("rules");
    expect(m.score).toBeGreaterThanOrEqual(70);
    const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, ids[0]));
    expect(job.categoryKey).not.toBeNull();
    // Re-scoring (e.g. after a profile edit) updates the match in place: still one row per job, same score.
    const again = await analyzeJobs(ids);
    expect(again.analyzedRules).toBe(1);
    const matches = await db.select().from(schema.jobMatches);
    expect(matches).toHaveLength(1);
    expect(matches[0].score).toBe(m.score);
    const n1 = await notifyForJobs(ids);
    const n2 = await notifyForJobs(ids);
    expect(n1 + n2).toBeLessThanOrEqual(1);
  });

  it("re-weights scores without re-analysis", async () => {
    const { reweightAllMatches } = await import("@/lib/matching");
    const { eq } = await import("drizzle-orm");
    await db
      .update(schema.searchPreferences)
      .set({ scoringWeights: { experience: 0, skills: 0, industry: 0, responsibilities: 0, salary: 100, location: 0 } })
      .where(eq(schema.searchPreferences.id, 1));
    await reweightAllMatches();
    const [m] = await db.select().from(schema.jobMatches);
    expect(m.score).toBe(100); // advertised 16 LPA ≥ preferred 12 LPA → salary fit 1.0
  });

  it("backs up and restores everything, including resume files", async () => {
    const { buildBackup, restoreBackup } = await import("@/lib/backup");
    const [job] = await db.select().from(schema.jobs);
    const [app] = await db
      .insert(schema.applications)
      .values({ jobId: job.id, companyName: job.companyName, position: job.title, stage: "applied", appliedAt: new Date("2026-11-20T04:00:00Z"), sortOrder: 1 })
      .returning();
    await db.insert(schema.interviews).values({ applicationId: app.id, scheduledAt: new Date("2026-12-10T08:30:00Z"), round: "HR Screening" });
    const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0x10]);
    await db.insert(schema.resumes).values({ name: "Wealth CV", track: "wealth", fileName: "cv.pdf", mimeType: "application/pdf", fileData: bytes, text: "resume text" });

    // Round-trip through JSON text, exactly like a downloaded file.
    const backup = JSON.parse(JSON.stringify(await buildBackup()));

    // Change data after the backup was taken.
    await db.delete(schema.applications);
    await db.update(schema.candidateProfile).set({ headline: "changed after backup" });

    const summary = await restoreBackup(backup);
    expect(summary.jobs).toBe(1);
    expect(summary.applications).toBe(1);
    expect(summary.companies).toBe(43 + 1);
    const [p] = await db.select().from(schema.candidateProfile);
    expect(p.headline).not.toBe("changed after backup");
    const [r] = await db.select().from(schema.resumes);
    expect(Buffer.compare(r.fileData!, bytes)).toBe(0);
    const [iv] = await db.select().from(schema.interviews);
    expect(iv.scheduledAt.toISOString()).toBe("2026-12-10T08:30:00.000Z");
    const [m] = await db.select().from(schema.jobMatches);
    expect(m.jobId).toBe(job.id);
    // Serial sequences continue after the restored ids.
    const [a2] = await db.insert(schema.applications).values({ companyName: "X", position: "Y", sortOrder: 2 }).returning();
    expect(a2.id).toBeGreaterThan(app.id);
  });

  it("rejects an invalid backup before touching any data", async () => {
    const { restoreBackup } = await import("@/lib/backup");
    const jobsBefore = (await db.select().from(schema.jobs)).length;
    const appsBefore = (await db.select().from(schema.applications)).length;
    await expect(restoreBackup({ format: "something-else" })).rejects.toThrow(/Unrecognised/);
    await expect(
      restoreBackup({ format: "career-command-centre/backup@2", candidateProfile: [], jobs: [{ title: "x", discoveredAt: "not a date" }] }),
    ).rejects.toThrow(/Invalid date/);
    expect((await db.select().from(schema.jobs)).length).toBe(jobsBefore);
    expect((await db.select().from(schema.applications)).length).toBe(appsBefore);
  });

  it("adds a company record only for the employer of a job it keeps", async () => {
    const { ingestJobs } = await import("@/lib/ingest");
    const { eq } = await import("drizzle-orm");
    const byName = (name: string) => db.select().from(schema.companies).where(eq(schema.companies.name, name));
    const before = (await db.select().from(schema.companies)).length;
    const stats = await ingestJobs(
      [
        fixture({ sourceUrl: "https://example.test/jobs/10", companyName: "Kept Broking Ltd" }),
        fixture({ sourceUrl: "https://example.test/jobs/11", companyName: "Filtered Software Inc", title: "Senior Software Engineer", description: "React and Node" }),
      ],
      "manual",
      "Test",
    );
    expect(stats.newIds).toHaveLength(1);
    expect(stats.filtered).toBe(1);
    expect(await byName("Kept Broking Ltd")).toHaveLength(1);
    expect(await byName("Filtered Software Inc")).toHaveLength(0);
    expect((await db.select().from(schema.companies)).length).toBe(before + 1);
  });
});
