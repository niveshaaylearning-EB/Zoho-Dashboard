import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// End-to-end scan pipeline on an isolated throwaway database, with the network stubbed:
// the stubbed Greenhouse board below exists only in this test.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobs-scan-"));
process.env.PGLITE_DIR = dir;
delete process.env.DATABASE_URL;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_AUTH_TOKEN;
for (const k of ["ADZUNA_APP_ID", "ADZUNA_APP_KEY", "JOOBLE_API_KEY", "SERPAPI_API_KEY"]) delete process.env[k];
(globalThis as { __jobsDb?: unknown }).__jobsDb = undefined;

const BOARD = "https://boards-api.greenhouse.io/v1/boards/testboard/jobs?content=true";
const posting = (id: number, title: string, location: string) => ({
  id,
  title,
  absolute_url: `https://job-boards.greenhouse.io/testboard/jobs/${id}`,
  first_published: new Date().toISOString(),
  location: { name: location },
  content:
    "&lt;p&gt;Stock broking and wealth management firm.&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Lead the wealth operations team&lt;/li&gt;&lt;li&gt;KYC/AML compliance and client onboarding&lt;/li&gt;&lt;li&gt;MIS reporting, mutual fund and PMS operations&lt;/li&gt;&lt;/ul&gt;&lt;p&gt;5-8 years of experience.&lt;/p&gt;",
});
let board: { status: number; jobs: ReturnType<typeof posting>[] } = { status: 200, jobs: [] };
// A remote-board answer (Himalayas' documented shape) and ECB exchange rates, for the international scan below.
const remoteJob = (slug: string, title: string, locationRestrictions: string[] = []) => ({
  title,
  companyName: "Acme Markets",
  employmentType: "Full Time",
  minSalary: 30000,
  maxSalary: 40000,
  currency: "USD",
  salaryPeriod: "annual",
  locationRestrictions,
  description:
    "<p>Fintech trading platform. Lead the client onboarding team: KYC/AML checks, account opening and escalations. 5+ years in broking or wealth operations.</p>",
  pubDate: Math.floor(Date.now() / 1000),
  applicationLink: `https://himalayas.app/companies/acme-markets/jobs/${slug}?utm_source=api`,
  guid: `https://himalayas.app/companies/acme-markets/jobs/${slug}`,
});
// A SmartRecruiters board (its public postings API: a list, then one request per full ad), for the full-ad test below.
const SR = "https://api.smartrecruiters.com/v1/companies/testbank/postings";
let srPostings: { id: string; name: string }[] = [];
const srAdsRead: string[] = [];
const fetchStub = vi.fn(async (input: string | URL | Request) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  if (url.startsWith(`${SR}?`))
    return ok({
      totalFound: srPostings.length,
      content: srPostings.map((p) => ({ ...p, releasedDate: new Date().toISOString(), location: { fullLocation: "Mumbai, Maharashtra, India" } })),
    });
  if (url.startsWith(`${SR}/`)) {
    const id = url.slice(SR.length + 1);
    srAdsRead.push(id);
    return ok({
      jobAd: { sections: { jobDescription: { title: "Job description", text: `<p>Ad ${id}: private bank, retail branch banking. Lead a team; client onboarding, KYC and MIS reporting. 5-8 years of experience.</p>` } } },
    });
  }
  if (url.startsWith("https://himalayas.app/jobs/api/search?"))
    return ok({
      jobs: [
        remoteJob("client-onboarding-team-lead", "Client Onboarding Team Lead"),
        remoteJob("senior-software-engineer", "Senior Software Engineer"), // irrelevant to the profile: not stored
        remoteJob("onboarding-lead-us", "Client Onboarding Lead", ["United States"]), // not open to India: dropped
      ],
    });
  if (url.startsWith("https://api.frankfurter.dev/v1/latest")) return ok({ base: "INR", date: "2026-12-01", rates: { USD: 0.0108108 } });
  if (url !== BOARD) return new Response("not found", { status: 404 });
  return board.status === 200
    ? new Response(JSON.stringify({ jobs: board.jobs }), { status: 200, headers: { "content-type": "application/json" } })
    : new Response("upstream error", { status: board.status });
});

describe("scan pipeline", () => {
  let db: Awaited<ReturnType<typeof import("@/db").getDb>>;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let scan: () => Promise<{ status: string; run: typeof import("@/db/schema").scanRuns.$inferSelect }>;
  let companyId: number;

  beforeAll(async () => {
    vi.stubGlobal("fetch", fetchStub);
    ({ schema } = await import("@/db"));
    db = await (await import("@/db")).getDb();
    ({ eq } = await import("drizzle-orm"));
    // Seeded defaults monitor real public boards; this suite uses only its stubbed board.
    expect((await db.select().from(schema.companies).where(eq(schema.companies.isMonitored, true))).map((c) => c.name).sort()).toEqual([
      "Canonical",
      "Coinbase",
      "Crypto.com",
      "Elastic",
      "Freshworks",
      "GitLab",
      "Groww",
      "Kotak Mahindra Bank",
      "Nium",
      "OKX",
      "Payoneer",
      "Paytm",
      "Stripe",
      "Supabase",
      "Twilio",
      "Upstox",
      "Wise",
    ]);
    await db.update(schema.companies).set({ isMonitored: false });
    // The international remote boards are covered by their own test at the end.
    await db.update(schema.searchPreferences).set({ internationalRemote: false });
    const { createScanRun, executeScan } = await import("@/lib/scan");
    scan = async () => {
      const r = await createScanRun("manual");
      const { status } = await executeScan(r.id);
      const [run] = await db.select().from(schema.scanRuns).where(eq(schema.scanRuns.id, r.id));
      return { status, run };
    };
  });
  afterAll(() => vi.unstubAllGlobals());

  const companySource = async () => (await db.select().from(schema.jobSources).where(eq(schema.jobSources.key, "company_boards")))[0];

  it("reports every unconfigured source as skipped and scans nothing", async () => {
    const { status, run } = await scan();
    expect(status).toBe("completed");
    expect(run.sourcesScanned).toBe(0);
    expect(run.sourceResults.every((r) => r.skipped)).toBe(true);
    expect(run.sourceResults.map((r) => r.key).sort()).toEqual([
      "adzuna",
      "company_boards",
      "himalayas",
      "jobicy",
      "jooble",
      "rss",
      "serpapi_google_jobs",
      "weworkremotely",
    ]);
    expect(run.sourceResults.find((r) => r.key === "himalayas")?.error).toMatch(/International remote jobs are switched off/);
    expect(run.log[0]).toMatch(/^\d\d:\d\d:\d\d Starting scan: 8 automated source\(s\)/);
    const src = await companySource();
    expect(src.lastStatus).toBe("not_configured");
    expect(src.lastError).toMatch(/No monitored companies/);
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("discovers relevant openings from a monitored company board, with real source URLs and no invented salary", async () => {
    const { normalizeCompany } = await import("@/lib/parse/normalize");
    const [c] = await db
      .insert(schema.companies)
      .values({ name: "Test Wealth Co", normalizedName: normalizeCompany("Test Wealth Co"), atsType: "greenhouse", atsSlug: "testboard", isMonitored: true, isPreferred: true })
      .returning();
    companyId = c.id;
    board = {
      status: 200,
      jobs: [
        posting(101, "Wealth Operations Manager", "Mumbai, Maharashtra, India"),
        posting(102, "Wealth Operations Team Leader", "Surat, Gujarat, India"),
        posting(103, "Senior Software Engineer", "Bengaluru, India"), // irrelevant to the profile: not stored
      ],
    };
    const { status, run } = await scan();
    expect(status).toBe("completed");
    expect(run.sourcesScanned).toBe(1);
    expect(run.jobsFetched).toBe(3);
    expect(run.jobsNew).toBe(2);
    expect(run.jobsAnalyzed).toBe(2);

    const jobs = await db.select().from(schema.jobs).where(eq(schema.jobs.companyId, companyId));
    expect(jobs.map((j) => j.sourceUrl).sort()).toEqual([
      "https://job-boards.greenhouse.io/testboard/jobs/101",
      "https://job-boards.greenhouse.io/testboard/jobs/102",
    ]);
    expect(jobs.every((j) => j.salaryType === "undisclosed" && j.salaryMinLpa == null && j.salaryMaxLpa == null)).toBe(true);
    const matches = await db.select().from(schema.jobMatches);
    expect(matches).toHaveLength(2);
    expect(matches.every((m) => m.method === "rules" && m.score >= 0 && m.score <= 100)).toBe(true);

    const src = await companySource();
    expect(src.lastStatus).toBe("ok");
    expect(src.lastJobsFound).toBe(3);
    const [co] = await db.select().from(schema.companies).where(eq(schema.companies.id, companyId));
    expect(co.lastMonitorStatus).toBe("ok: 3 postings");
  });

  it("closes openings that disappear from the board and de-duplicates the rest", async () => {
    board = { status: 200, jobs: [posting(101, "Wealth Operations Manager", "Mumbai, Maharashtra, India")] };
    const { status, run } = await scan();
    expect(status).toBe("completed");
    expect(run.jobsNew).toBe(0);
    expect(run.jobsClosed).toBe(1);
    const jobs = await db.select().from(schema.jobs).where(eq(schema.jobs.companyId, companyId));
    expect(jobs.find((j) => j.sourceUrl.endsWith("/102"))?.status).toBe("closed");
    expect(jobs.find((j) => j.sourceUrl.endsWith("/101"))?.status).toBe("open");
  });

  it("marks the run failed and raises a notification when every source that ran failed", async () => {
    board = { status: 500, jobs: [] };
    const { status, run } = await scan();
    expect(status).toBe("failed");
    expect(run.sourcesFailed).toBe(1);
    const failed = run.sourceResults.find((r) => r.key === `company:${companyId}`);
    expect(failed?.error).toMatch(/HTTP 500/);
    const src = await companySource();
    expect(src.lastStatus).toBe("error");
    const notes = await db.select().from(schema.notifications).where(eq(schema.notifications.type, "scan"));
    expect(notes.some((n) => n.title === "Job scan failed")).toBe(true);
    // A failed board read must never close the jobs it previously found.
    const open = await db.select().from(schema.jobs).where(eq(schema.jobs.status, "open"));
    expect(open.map((j) => j.sourceUrl)).toContain("https://job-boards.greenhouse.io/testboard/jobs/101");
  });

  it("reads the full ad of every role it stores from a board that lists roles without one", async () => {
    const { normalizeCompany } = await import("@/lib/parse/normalize");
    const [bank] = await db
      .insert(schema.companies)
      .values({ name: "Test Bank", normalizedName: normalizeCompany("Test Bank"), industry: "Banking", atsType: "smartrecruiters", atsSlug: "testbank", isMonitored: true, isPreferred: true })
      .returning();
    srPostings = [
      { id: "ops", name: "Wealth Operations Manager" }, // in your field
      { id: "acq", name: "Premier Acquisition Manager - Sales" }, // outside the field's titles, but kept at a preferred bank
      { id: "dev", name: "Senior Software Engineer" }, // filtered out: its ad is never read
    ];
    const r = await (await import("@/lib/scan")).createScanRun("company");
    await (await import("@/lib/scan")).executeScan(r.id, { companyIds: [bank.id] });

    const stored = await db.select().from(schema.jobs).where(eq(schema.jobs.companyId, bank.id));
    expect(stored.map((j) => j.sourceUrl).sort()).toEqual(["https://jobs.smartrecruiters.com/testbank/acq", "https://jobs.smartrecruiters.com/testbank/ops"]);
    expect(stored.every((j) => j.description.includes(`Ad ${j.sourceUrl.split("/").pop()}`))).toBe(true);
    expect(srAdsRead.sort()).toEqual(["acq", "ops"]);
    await db.update(schema.companies).set({ isMonitored: false }).where(eq(schema.companies.id, bank.id));
  });

  it("stores international remote roles open to India, and skips the remote boards when they are switched off", async () => {
    await db.update(schema.searchPreferences).set({ internationalRemote: true });
    await db.update(schema.jobSources).set({ config: { queriesPerScan: 1 } }).where(eq(schema.jobSources.key, "himalayas"));
    const { createScanRun, executeScan } = await import("@/lib/scan");
    const runOnly = async (key: string) => {
      const r = await createScanRun("manual");
      await executeScan(r.id, { sourceKeys: [key] });
      return (await db.select().from(schema.scanRuns).where(eq(schema.scanRuns.id, r.id)))[0];
    };

    const run = await runOnly("himalayas");
    expect(run.status).toBe("completed");
    expect(run.jobsFetched).toBe(2); // the US-only role never leaves the connector
    expect(run.jobsNew).toBe(1);
    const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.sourceKey, "himalayas"));
    expect(job).toMatchObject({
      title: "Client Onboarding Team Lead",
      country: "Worldwide",
      workMode: "remote",
      city: null,
      sourceUrl: "https://himalayas.app/companies/acme-markets/jobs/client-onboarding-team-lead",
      applyUrl: "https://himalayas.app/companies/acme-markets/jobs/client-onboarding-team-lead?utm_source=api",
      salaryMinLpa: 27.8, // USD 30,000 × ₹92.50 = ₹27.75 lakh
      salaryMaxLpa: 37,
      salaryType: "advertised",
      salaryRaw: "USD 30,000–40,000/yr (≈₹92.50/USD, ECB 2026-12-01)",
    });
    const [match] = await db.select().from(schema.jobMatches).where(eq(schema.jobMatches.jobId, job.id));
    expect(match.reasons).toContain("Remote role open to applicants in India (Worldwide); the employer is abroad.");

    await db.update(schema.searchPreferences).set({ internationalRemote: false });
    fetchStub.mockClear();
    const off = await runOnly("himalayas");
    expect(off.sourceResults).toEqual([expect.objectContaining({ key: "himalayas", skipped: true })]);
    expect(fetchStub).not.toHaveBeenCalled();
    const [src] = await db.select().from(schema.jobSources).where(eq(schema.jobSources.key, "himalayas"));
    expect(src.lastStatus).toBe("skipped");
  });
});
