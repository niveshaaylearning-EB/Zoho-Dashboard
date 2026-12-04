import { beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Server actions exercised exactly as the UI forms call them, against an isolated throwaway database.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobs-actions-"));
process.env.PGLITE_DIR = dir;
delete process.env.DATABASE_URL;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_AUTH_TOKEN;
(globalThis as { __jobsDb?: unknown }).__jobsDb = undefined;

vi.mock("@/lib/auth", () => ({ requireAuth: async () => {}, isAuthenticated: async () => true }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const form = (fields: Record<string, string | Blob>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};

describe("server actions", () => {
  let db: Awaited<ReturnType<typeof import("@/db").getDb>>;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;

  beforeAll(async () => {
    ({ schema } = await import("@/db"));
    db = await (await import("@/db")).getDb();
    ({ eq } = await import("drizzle-orm"));
  });

  it("saves the profile, including work history, and rejects bad input without changes", async () => {
    const { saveProfile } = await import("@/app/actions/settings");
    const bad = await saveProfile(form({ experienceYears: "abc", workHistory: "[]" }));
    expect(bad.ok).toBe(false);
    const ok = await saveProfile(
      form({
        fullName: "Test Candidate",
        headline: "Ops lead",
        experienceYears: "6.5",
        education: "BCA",
        skills: "KYC and AML Compliance\nClient Onboarding",
        certifications: "NISM Series XXV-A",
        industries: "Wealth Management",
        workHistory: JSON.stringify([{ title: "Team Leader", company: "Firm A", period: "2022 – Present", highlights: ["Led a team", ""] }]),
        openToRelocation: "on",
      }),
    );
    expect(ok.ok).toBe(true);
    const [p] = await db.select().from(schema.candidateProfile);
    expect(p.experienceYears).toBe(6.5);
    expect(p.skills).toEqual(["KYC and AML Compliance", "Client Onboarding"]);
    expect(p.workHistory).toEqual([{ title: "Team Leader", company: "Firm A", period: "2022 – Present", highlights: ["Led a team"] }]);
    expect(p.openToRelocation).toBe(true);
  });

  it("validates and saves search preferences and categories", async () => {
    const { savePreferences, saveCategories } = await import("@/app/actions/settings");
    expect((await savePreferences(form({ minMonthlySalary: "60000" }))).ok).toBe(false); // no work mode selected
    const res = await savePreferences(form({ minMonthlySalary: "70000", mode_remote: "on", mode_hybrid: "on", "type_full-time": "on", preferredLocations: "Surat\nMumbai", minScoreToKeep: "40" }));
    expect(res.ok).toBe(true);
    const [prefs] = await db.select().from(schema.searchPreferences);
    expect(prefs.minMonthlySalary).toBe(70000);
    expect(prefs.workModes).toEqual(["remote", "hybrid"]);
    expect(prefs.preferredLocations).toEqual(["Surat", "Mumbai"]);

    const dup = await saveCategories([
      { key: "", name: "Ops", titles: ["A"], minLpa: null, enabled: true },
      { key: "", name: "ops", titles: ["B"], minLpa: null, enabled: true },
    ]);
    expect(dup.ok).toBe(false);
    const cats = await saveCategories([
      { key: "wealth", name: "Wealth Management", titles: ["Wealth Manager", " "], minLpa: null, enabled: true },
      { key: "", name: "Fund Accounting", titles: ["Fund Accountant"], minLpa: null, enabled: false },
    ]);
    expect(cats.ok).toBe(true);
    const rows = await db.select().from(schema.searchCategories);
    expect(rows.map((r) => r.key).sort()).toEqual(["fund_accounting", "wealth"]);
    expect(rows.find((r) => r.key === "wealth")?.titles).toEqual(["Wealth Manager"]);
  });

  it("adds jobs manually and by CSV, requiring a real source URL and detecting duplicates", async () => {
    const { addManualJob, importJobsCsv } = await import("@/app/actions/jobs");
    expect((await addManualJob(form({ title: "Ops Manager", company: "Acme" }))).ok).toBe(false); // no URL
    const desc = "Wealth operations team lead for a stock broking firm. KYC/AML, client onboarding, MIS reporting, mutual fund operations. 5-8 years.";
    const added = await addManualJob(form({ title: "Wealth Operations Manager", company: "Acme Broking", url: "https://careers.acme.test/jobs/77", location: "Surat", salary: "₹10-14 LPA", description: desc }));
    expect(added.ok).toBe(true);
    const again = await addManualJob(form({ title: "Wealth Operations Manager", company: "Acme Broking", url: "https://careers.acme.test/jobs/77", description: desc }));
    expect(again.ok).toBe(false);

    const csv = `title,company,url,location,salary,description\n"Client Onboarding Lead","Beta Wealth","https://beta.test/j/1","Ahmedabad","","${desc}"\n"No URL row","Beta Wealth","","Pune","",""\n`;
    const res = await importJobsCsv(form({ file: new File([csv], "jobs.csv", { type: "text/csv" }) }));
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.message).toMatch(/^1 imported/);
    const jobs = await db.select().from(schema.jobs);
    expect(jobs).toHaveLength(2);
    const beta = jobs.find((j) => j.companyName === "Beta Wealth")!;
    expect(beta.salaryType).toBe("undisclosed"); // empty salary is never guessed
    expect(beta.sourceUrl).toBe("https://beta.test/j/1");
  });

  it("tracks a job through the pipeline with events, applied date and interviews", async () => {
    const { trackJob, moveApplication, saveInterview, saveApplication } = await import("@/app/actions/applications");
    const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.companyName, "Acme Broking"));
    const t = await trackJob(job.id);
    expect(t.ok).toBe(true);
    if (!t.ok) return;
    expect((await trackJob(job.id)).ok).toBe(true); // second call returns the same card
    expect(await db.select().from(schema.applications)).toHaveLength(1);

    expect((await moveApplication(t.applicationId, "applied", 123)).ok).toBe(true);
    let [app] = await db.select().from(schema.applications);
    expect(app.appliedAt).not.toBeNull();
    expect(app.sortOrder).toBe(123);
    const [j2] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, job.id));
    expect(j2.userStatus).toBe("applied");

    // The browser converts datetime-local to an ISO instant before submitting.
    const iv = await saveInterview(form({ applicationId: String(app.id), scheduledAt: "2026-12-10T08:30:00.000Z", round: "HR Screening", mode: "video" }));
    expect(iv.ok).toBe(true);
    [app] = await db.select().from(schema.applications);
    expect(app.stage).toBe("first_interview"); // booking an interview moves the card along
    const [interview] = await db.select().from(schema.interviews);
    expect(interview.scheduledAt.toISOString()).toBe("2026-12-10T08:30:00.000Z");
    const events = await db.select().from(schema.applicationEvents).where(eq(schema.applicationEvents.applicationId, app.id));
    expect(events.map((e) => e.toStage)).toEqual(["interested", "applied", "first_interview"]);

    const bad = await saveApplication(form({ companyName: "X", position: "Y", recruiterEmail: "not-an-email" }));
    expect(bad.ok).toBe(false);
    const manual = await saveApplication(form({ companyName: "Referral Co", position: "Operations Lead", stage: "applied", nextFollowUpAt: "2026-12-05T03:30:00.000Z" }));
    expect(manual.ok).toBe(true);
  });

  it("uploads a DOCX resume and extracts its text", async () => {
    const { uploadResume, updateResumeMeta } = await import("@/app/actions/resumes");
    const { Document, Packer, Paragraph } = await import("docx");
    const doc = new Document({
      sections: [
        {
          children: [
            new Paragraph("Test Candidate — Team Leader, Wealth Department"),
            new Paragraph("Led client onboarding, KYC and AML compliance, mutual fund and PMS operations and MIS reporting for a broking firm."),
          ],
        },
      ],
    });
    const buf = await Packer.toBuffer(doc);
    const file = new File([new Uint8Array(buf)], "cv.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
    const res = await uploadResume(form({ file, track: "wealth", name: "Wealth CV" }));
    expect(res.ok).toBe(true);
    const [r] = await db.select().from(schema.resumes);
    expect(r.track).toBe("wealth");
    expect(r.text).toContain("KYC and AML compliance");
    expect(r.fileData?.length).toBe(buf.length);
    expect((await updateResumeMeta(r.id, { track: "nonsense" })).ok).toBe(false);
    expect((await updateResumeMeta(r.id, { isDefault: true })).ok).toBe(true);

    const empty = await uploadResume(form({ file: new File(["hi"], "x.txt", { type: "text/plain" }) }));
    expect(empty.ok).toBe(false); // too little text to be a resume
  });

  it("refuses AI generation clearly when no API key is configured", async () => {
    const { generateDocument } = await import("@/app/actions/resumes");
    const [job] = await db.select().from(schema.jobs).limit(1);
    const res = await generateDocument(form({ kind: "cover_letter", jobId: String(job.id) }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/ANTHROPIC_API_KEY/);
  });

  it("guards company monitoring and source settings", async () => {
    const { saveCompany, setCompanyFlag } = await import("@/app/actions/companies");
    const { updateSource } = await import("@/app/actions/settings");
    expect((await saveCompany(form({ name: "New Co", isMonitored: "on" }))).ok).toBe(false); // no careers source
    expect((await saveCompany(form({ name: "New Co", website: "ftp://x" }))).ok).toBe(false);
    const ok = await saveCompany(form({ name: "New Co", atsType: "greenhouse", atsSlug: "newco", isMonitored: "on" }));
    expect(ok.ok).toBe(true);
    expect((await saveCompany(form({ name: "New Co" }))).ok).toBe(false); // duplicate name
    const [hdfc] = await db.select().from(schema.companies).where(eq(schema.companies.name, "HDFC Bank"));
    expect((await setCompanyFlag(hdfc.id, "isMonitored", true)).ok).toBe(false);

    expect((await updateSource("linkedin", { enabled: true })).ok).toBe(false); // no permitted automation
    expect((await updateSource("rss", { config: { feeds: ["not a url"] } })).ok).toBe(false);
    expect((await updateSource("rss", { config: { feeds: ["https://example.test/jobs.rss"] } })).ok).toBe(true);
    const [rss] = await db.select().from(schema.jobSources).where(eq(schema.jobSources.key, "rss"));
    expect(rss.config.feeds).toEqual(["https://example.test/jobs.rss"]);
  });

  it("requires explicit confirmation before restoring a backup", async () => {
    const { restoreFromBackup } = await import("@/app/actions/settings");
    const file = new File(["{}"], "b.json", { type: "application/json" });
    const noConfirm = await restoreFromBackup(form({ file }));
    expect(noConfirm.ok).toBe(false);
    const badJson = await restoreFromBackup(form({ file: new File(["{not json"], "b.json"), confirm: "REPLACE" }));
    expect(badJson.ok).toBe(false);
    if (!badJson.ok) expect(badJson.error).toMatch(/Nothing was changed/);
    expect((await db.select().from(schema.jobs)).length).toBe(2);
  });

  it("exports CSV with spreadsheet formulas neutralised and streams the backup", async () => {
    const { addManualJob } = await import("@/app/actions/jobs");
    const added = await addManualJob(
      form({
        title: "=HYPERLINK(\"https://evil.test\",\"Operations Manager\")",
        company: "@Acme Broking",
        url: "https://careers.acme.test/jobs/99",
        description: "Wealth operations team lead. KYC/AML, client onboarding, MIS reporting. 5-8 years.",
      }),
    );
    expect(added.ok).toBe(true);
    const { GET } = await import("@/app/api/export/[kind]/route");
    const call = (kind: string) => GET(new Request(`http://localhost/api/export/${kind}`), { params: Promise.resolve({ kind }) } as never);

    const csvRes = await call("jobs.csv");
    expect(csvRes.headers.get("content-type")).toMatch(/text\/csv/);
    const text = await csvRes.text();
    expect(text).toContain(`"'=HYPERLINK(""https://evil.test"",""Operations Manager"")"`);
    expect(text).toContain("'@Acme Broking");
    expect(text).not.toMatch(/(^|,)=HYPERLINK/m);

    const backup = JSON.parse(await (await call("backup.json")).text());
    expect(backup.format).toBe("career-command-centre/backup@2");
    expect(backup.jobs).toHaveLength(3);
    expect(backup.resumes[0].fileData).toMatch(/^[A-Za-z0-9+/]+=*$/); // the uploaded DOCX travels as base64
  });
});
