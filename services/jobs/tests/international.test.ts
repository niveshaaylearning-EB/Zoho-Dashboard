import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorContext, RawJob } from "@/lib/sources/types";
import { detectWorkMode, locationStatementRegion, openRemoteRegion, parseLocation, regionFromPlaces, titleExcludesIndia } from "@/lib/parse/job-fields";
import { ruleMatch } from "@/lib/matching/rules";
import { DEFAULT_CATEGORIES } from "@/lib/defaults-data";
import { TEST_PREFERENCES as DEFAULT_PREFERENCES, TEST_PROFILE as DEFAULT_PROFILE } from "./fixtures/profile";

// International remote discovery: eligibility parsing, the remote-board connectors and the Oracle careers reader,
// with the network stubbed. Every payload below follows the provider's documented shape and is a test fixture only.
type Call = { url: string; init?: RequestInit };
let calls: Call[] = [];
let respond: (url: string, init?: RequestInit) => Response = () => new Response("unexpected", { status: 500 });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const FX = { amount: 1, base: "INR", date: "2026-12-01", rates: { USD: 0.0108108, EUR: 0.0099118 } }; // ≈ ₹92.50 per USD

beforeAll(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push({ url, init });
      if (url.startsWith("https://api.frankfurter.dev/v1/latest")) return json(FX);
      return respond(url, init);
    }),
  );
});
beforeEach(async () => {
  (await import("@/lib/fx")).resetFxCache();
});
afterEach(() => {
  calls = [];
  delete process.env.HIMALAYAS_API_KEY;
});

const ctx = (titles: string[], config: Record<string, unknown> = {}): ConnectorContext => ({
  queries: titles.map((title) => ({ title, categoryKey: "test" })),
  config,
  log: () => {},
});

describe("where a remote role can be done from", () => {
  it("recognises regions that include India and rejects ones that do not", () => {
    expect(openRemoteRegion("Home based - Worldwide", null)).toBe("Worldwide");
    expect(openRemoteRegion("Remote, Global", null)).toBe("Worldwide");
    expect(openRemoteRegion("Remote Roles - APAC", null)).toBe("APAC");
    expect(openRemoteRegion("Remote - India", null)).toBe("India");
    expect(openRemoteRegion("Northeast Asia (Remote)", null)).toBeNull();
    expect(openRemoteRegion("Remote, South-East Asia", null)).toBeNull();
    expect(openRemoteRegion("Remote, EMEA", null)).toBeNull();
    expect(openRemoteRegion("Remote - US", null)).toBeNull();
    expect(openRemoteRegion("Anywhere in the US", "remote")).toBeNull();
    expect(openRemoteRegion("Singapore", "office")).toBeNull(); // on-site abroad
    expect(regionFromPlaces([], true)).toBe("Worldwide");
    expect(regionFromPlaces([])).toBeNull();
    expect(regionFromPlaces(["India"])).toBe("India");
    expect(regionFromPlaces(["India", "Philippines"])).toBe("India, Philippines");
    expect(regionFromPlaces(["Australia", "Japan", "New Zealand", "Singapore", "South Korea"])).toBeNull();
    expect(regionFromPlaces(["Anywhere in the World"])).toBe("Worldwide");
    expect(regionFromPlaces(["Asia Only"])).toBe("Asia");
    expect(regionFromPlaces(["USA Only"])).toBeNull();
    expect(parseLocation("Remote - Worldwide")).toMatchObject({ country: "Worldwide", isIndia: false });
    expect(detectWorkMode("Home based - EMEA")).toBe("remote");
  });

  it("spots titles limited to another country", () => {
    expect(titleExcludesIndia("German Speaking Customer Support Representative (Remote in Greece)")).toBe(true);
    expect(titleExcludesIndia("Customer Success Manager (US only)")).toBe(true);
    expect(titleExcludesIndia("Account Manager - EMEA")).toBe(true);
    expect(titleExcludesIndia("Customer Success Manager, Enterprise (Florida)")).toBe(true);
    expect(titleExcludesIndia("Customer Success Manager - APAC")).toBe(false);
    expect(titleExcludesIndia("Operations Lead")).toBe(false);
  });

  it("reads an ad's own statement of where the job is", () => {
    // Location lines as job ads write them (these are the shapes We Work Remotely listings carry).
    for (const line of [
      "Remote - USA",
      "US - Remote",
      "Remote, U.S.",
      "United States | Remote",
      "San Francisco, CA, New York, NY, Portland, OR, or Remote within United States",
      "Remote - Chicago, Illinois",
      "Remote - Indianapolis, Indiana",
      "Canada - Remote (ON, AB, BC, or NS Only)",
      "Remote - MX",
      "Remote - United Kingdom",
      "Hungary - Budapest",
      "Tallinn, Estonia",
    ]) {
      expect(locationStatementRegion(line), line).toBeNull();
    }
    expect(locationStatementRegion("India")).toBe("India");
    expect(locationStatementRegion("Bengaluru, India - Remote")).toBe("India");
    expect(locationStatementRegion("APAC - Remote")).toBe("APAC");
    expect(locationStatementRegion("Worldwide")).toBe("Worldwide");
    expect(locationStatementRegion("Remote")).toBeUndefined();
    expect(locationStatementRegion("")).toBeUndefined();
  });
});

describe("Himalayas", () => {
  const job = (over: Record<string, unknown> = {}) => ({
    title: "Client Onboarding Team Lead",
    excerpt: "Lead onboarding for a trading platform.",
    companyName: "Acme Markets",
    companySlug: "acme-markets",
    companyLogo: "https://cdn.example.test/acme.png",
    employmentType: "Full Time",
    minSalary: 30000,
    maxSalary: 40000,
    currency: "USD",
    salaryPeriod: "annual",
    seniority: ["Mid-level"],
    locationRestrictions: [],
    timezoneRestrictions: [],
    categories: ["Customer-Onboarding"],
    description: "<p>Fintech trading platform. Lead the client onboarding team: KYC/AML checks and account opening.</p>",
    pubDate: 1796208587,
    expiryDate: 1801392586,
    applicationLink: "https://himalayas.app/companies/acme-markets/jobs/client-onboarding-team-lead?utm_source=api",
    guid: "https://himalayas.app/companies/acme-markets/jobs/client-onboarding-team-lead",
    ...over,
  });

  it("asks for roles open to India, keeps the apply link unchanged and converts the salary at the ECB rate", async () => {
    const { runHimalayas } = await import("@/lib/sources/remote-boards");
    process.env.HIMALAYAS_API_KEY = "test-himalayas";
    respond = () =>
      json({
        jobs: [
          job(),
          job({ title: "Support Lead", guid: "https://himalayas.app/companies/x/jobs/us", applicationLink: "https://himalayas.app/companies/x/jobs/us?utm_source=api", locationRestrictions: ["United States"] }),
          job({ title: "Customer Success Manager (US only)", guid: "https://himalayas.app/companies/x/jobs/us2", applicationLink: "https://himalayas.app/companies/x/jobs/us2?utm_source=api" }),
        ],
      });
    const res = await runHimalayas(ctx(["Client Onboarding Lead", "KYC Analyst"], { queriesPerScan: 1 }));
    const api = calls.filter((c) => c.url.includes("himalayas.app"));
    expect(api).toHaveLength(1);
    const u = new URL(api[0].url);
    expect(u.origin + u.pathname).toBe("https://himalayas.app/jobs/api/search");
    expect(Object.fromEntries(u.searchParams)).toEqual({ q: "Client Onboarding Lead", country: "IN", sort: "recent" });
    expect((api[0].init?.headers as Record<string, string>).Authorization).toBe("Bearer test-himalayas");
    expect(res.nextConfig).toEqual({ cursor: 1 });
    expect(res.jobs).toHaveLength(1);
    expect(res.jobs[0]).toMatchObject({
      title: "Client Onboarding Team Lead",
      companyName: "Acme Markets",
      sourceUrl: "https://himalayas.app/companies/acme-markets/jobs/client-onboarding-team-lead",
      applyUrl: "https://himalayas.app/companies/acme-markets/jobs/client-onboarding-team-lead?utm_source=api",
      locationRaw: "Remote (Worldwide)",
      openToIndia: true,
      region: "Worldwide",
      workModeHint: "remote",
      salaryMinLpa: 27.8, // USD 30,000 × ₹92.50 = ₹27.75 lakh
      salaryMaxLpa: 37,
    });
    expect(res.jobs[0].salaryText).toBe("USD 30,000–40,000/yr (≈₹92.50/USD, ECB 2026-12-01)");
  });

  it("fails the source on a rejected key but only warns when one search fails", async () => {
    const { runHimalayas } = await import("@/lib/sources/remote-boards");
    respond = () => json({ error: "unauthorized" }, 401);
    await expect(runHimalayas(ctx(["KYC Analyst"]))).rejects.toThrow(/HTTP 401/);
    respond = (url) => (new URL(url).searchParams.get("q") === "KYC Analyst" ? json({ error: "busy" }, 503) : json({ jobs: [job()] }));
    const res = await runHimalayas(ctx(["KYC Analyst", "Client Onboarding Lead"], { queriesPerScan: 2 }));
    expect(res.jobs).toHaveLength(1);
    expect(res.warnings?.[0]).toMatch(/KYC Analyst.*HTTP 503/);
  });
});

describe("We Work Remotely", () => {
  const item = (title: string, region: string, country = "", slug = title.toLowerCase().replace(/\W+/g, "-")) => `
    <item>
      <title>${title}</title>
      <region>${region}</region>
      <country>${country}</country>
      <state></state>
      <skills>Customer Support</skills>
      <category>Customer Support</category>
      <type>Full-Time</type>
      <description>&lt;p&gt;Support for a brokerage app. Headquarters: Remote&lt;/p&gt;</description>
      <pubDate>Wed, 02 Dec 2026 11:00:22 +0000</pubDate>
      <expires_at>Fri, 01 Jan 2027 11:00:14 +0000</expires_at>
      <guid>https://weworkremotely.com/remote-jobs/${slug}</guid>
      <link>https://weworkremotely.com/remote-jobs/${slug}</link>
    </item>`;
  const feed = (...items: string[]) =>
    new Response(`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>WWR</title>${items.join("")}</channel></rss>`, {
      status: 200,
      headers: { "content-type": "application/rss+xml" },
    });

  it("keeps worldwide, India and Asia listings and drops ones limited to other countries", async () => {
    const { runWeWorkRemotely } = await import("@/lib/sources/remote-boards");
    respond = () =>
      feed(
        item("Acme: Customer Support Team Lead", "Anywhere in the World"),
        item("Beta: Client Success Manager", "Anywhere in the World", "🇮🇳 India"),
        item("Gamma: Operations Specialist", "Asia Only"),
        item("Delta: Support Lead", "USA Only"),
        item("Eco AB: German Speaking Customer Support Representative (Remote in Greece)", "Europe Only"),
        item("Zeta: Support Specialist", "Anywhere in the World", "🇺🇸 United States of America"),
        item("Theta: Account Manager", ""),
      );
    const res = await runWeWorkRemotely(ctx([], { feeds: ["https://weworkremotely.com/categories/remote-customer-support-jobs.rss"] }));
    expect(res.jobs.map((j) => [j.companyName, j.title, j.region])).toEqual([
      ["Acme", "Customer Support Team Lead", "Worldwide"],
      ["Beta", "Client Success Manager", "India"],
      ["Gamma", "Operations Specialist", "Asia"],
    ]);
    expect(res.jobs[0]).toMatchObject({
      sourceUrl: "https://weworkremotely.com/remote-jobs/acme-customer-support-team-lead",
      applyUrl: "https://weworkremotely.com/remote-jobs/acme-customer-support-team-lead",
      locationRaw: "Remote (Worldwide)",
      employmentType: "Full-Time",
      openToIndia: true,
    });
    expect(res.jobs[0].description).toMatch(/brokerage app/);
  });

  it("drops listings filed under Anywhere in the World whose own location line limits them to other countries", async () => {
    const { runWeWorkRemotely } = await import("@/lib/sources/remote-boards");
    // The description markup We Work Remotely publishes: an optional logo, then a Headquarters line and a URL line.
    const withAd = (title: string, region: string, headquarters: string) =>
      item(title, region).replace(
        /<description>[\s\S]*?<\/description>/,
        `<description>&lt;img src="https://example.test/logo.gif" /&gt;

&lt;p&gt;
  &lt;strong&gt;Headquarters:&lt;/strong&gt; ${headquarters}
    &lt;br /&gt;&lt;strong&gt;URL:&lt;/strong&gt; &lt;a href="https://example.test"&gt;https://example.test&lt;/a&gt;
&lt;/p&gt;

&lt;p&gt;Support for a brokerage app.&lt;/p&gt;</description>`,
      );
    respond = () =>
      feed(
        withAd("Abnormal: Customer Success Manager, Enterprise", "Anywhere in the World", "Remote - USA"),
        withAd("Glean: Field Operations Manager", "Anywhere in the World", "San Francisco, CA, New York, NY, or Remote within United States"),
        withAd("Iota: Support Lead", "Anywhere in the World", "Berlin, Germany"),
        withAd("Acme: Customer Support Team Lead", "Anywhere in the World", "Remote"),
        withAd("Kappa: Client Onboarding Lead", "Anywhere in the World", "APAC - Remote"),
        withAd("Lambda: Operations Executive", "Asia Only", "India"),
        withAd("Mu: Support Specialist", "USA Only", "Remote"),
      );
    const res = await runWeWorkRemotely(ctx([], { feeds: ["https://weworkremotely.com/categories/remote-customer-support-jobs.rss"] }));
    expect(res.jobs.map((j) => [j.companyName, j.region, j.locationRaw])).toEqual([
      ["Acme", "Worldwide", "Remote (Worldwide)"],
      ["Kappa", "APAC", "Remote (APAC)"],
      ["Lambda", "India", "Remote (India)"],
    ]);
    expect(res.jobs[0].description).toMatch(/Headquarters: Remote[\s\S]*brokerage app/);
  });

  it("reads its five default category feeds when none are configured", async () => {
    const { runWeWorkRemotely, WWR_DEFAULT_FEEDS } = await import("@/lib/sources/remote-boards");
    respond = () => feed();
    await runWeWorkRemotely(ctx([], { feeds: [] }));
    expect(calls.map((c) => c.url)).toEqual(WWR_DEFAULT_FEEDS);
  });
});

describe("Jobicy", () => {
  it("makes one filtered request and keeps only listings open to India, linked to Jobicy", async () => {
    const { runJobicy } = await import("@/lib/sources/remote-boards");
    const listing = (id: number, jobTitle: string, jobGeo: string, extra: Record<string, unknown> = {}) => ({
      id,
      url: `https://jobicy.com/jobs/${id}-x`,
      jobSlug: `${id}-x`,
      jobTitle,
      companyName: "Acme &amp; Co",
      companyLogo: "",
      jobIndustry: ["Customer Support &amp; Success"],
      jobType: ["Full-Time"],
      jobGeo,
      jobLevel: "Senior",
      jobExcerpt: "Excerpt",
      jobDescription: "<p>Customer success for a payments platform.</p>",
      pubDate: "2026-12-02T05:17:22+00:00",
      expiryDate: "2027-01-01T23:59:59+00:00",
      ...extra,
    });
    respond = () =>
      json({
        jobs: [
          listing(1, "Customer Success Lead", "Anywhere", { salaryMin: 2000, salaryMax: 2500, salaryCurrency: "EUR", salaryPeriod: "monthly" }),
          listing(2, "Support Operations Manager", "APAC,  EMEA"),
          listing(3, "Product Support Engineer - APAC", "Australia,  Japan,  New Zealand,  Singapore,  South Korea"),
          listing(4, "Account Executive", "USA"),
        ],
      });
    const res = await runJobicy(ctx([]));
    expect(calls).toHaveLength(2); // the listing request, then the exchange rates for the EUR salary
    const u = new URL(calls[0].url);
    expect(u.origin + u.pathname).toBe("https://jobicy.com/api/jobs");
    expect(Object.fromEntries(u.searchParams)).toEqual({ count: "100", geo: "anywhere,apac", industry: "supporting,management,business,seller,accounting-finance,legal" });
    expect(res.jobs.map((j) => [j.title, j.region, j.sourceUrl])).toEqual([
      ["Customer Success Lead", "Worldwide", "https://jobicy.com/jobs/1-x"],
      ["Support Operations Manager", "APAC", "https://jobicy.com/jobs/2-x"],
    ]);
    expect(res.jobs[0].companyName).toBe("Acme & Co");
    // €2,000–2,500 a month at ≈ ₹100.89/EUR is ₹24.2–30.3 LPA.
    expect(res.jobs[0]).toMatchObject({ salaryMinLpa: 24.2, salaryMaxLpa: 30.3 });
    expect(res.jobs[0].salaryText).toMatch(/^EUR 2,000–2,500\/month \(≈₹100\.89\/EUR, ECB 2026-12-01\)$/);
  });
});

describe("company boards", () => {
  const company = { id: 7, name: "Test Bank", atsType: "oracle", atsSlug: null, careersUrl: "https://hcm.example.test/hcmUI/CandidateExperience/en/sites/CX" };
  const req = (Id: string, Title: string, PrimaryLocation = "Mumbai, Maharashtra, India") => ({
    Id,
    Title,
    PostedDate: "2026-12-02",
    PrimaryLocation,
    PrimaryLocationCountry: "IN",
    WorkplaceTypeCode: "ORA_ON_SITE",
    ShortDescriptionStr: "",
    secondaryLocations: [],
  });

  it("reads an Oracle career site: title searches, newest postings, and full ads only for new relevant roles", async () => {
    const { fetchCompanyBoard, cleanOracleTitle } = await import("@/lib/sources/company-boards");
    expect(cleanOracleTitle("Relationship Manager - HNI_Kotak Private Banking_0411_1780_1067555")).toBe("Relationship Manager - HNI – Kotak Private Banking");
    expect(cleanOracleTitle("Relationship Manager_RARF(RETAIL)_0405_0461_1101815_HRR")).toBe("Relationship Manager – RARF(RETAIL)");
    respond = (url) => {
      if (url.includes("recruitingCEJobRequisitionDetails"))
        return json({
          items: [
            {
              ExternalDescriptionStr: "<p>Manage a book of HNI clients.</p>",
              ExternalResponsibilitiesStr: "<p>Acquire HNI clients<br>Cross-sell mutual funds and PMS</p>",
              ExternalQualificationsStr: "<p>5+ years in wealth management</p>",
              ExternalPostedStartDate: "2026-12-02T08:19:40+00:00",
              ExternalPostedEndDate: "2027-01-30T18:30:00+00:00",
              JobSchedule: "Full time",
            },
          ],
        });
      if (url.includes("keyword=Wealth%20Manager"))
        return json({ items: [{ TotalJobsCount: 1, requisitionList: [req("101", "Relationship Manager - HNI_Kotak Private Banking_0411_1780_1067555")] }] });
      return json({ items: [{ TotalJobsCount: 3, requisitionList: [req("101", "Relationship Manager - HNI_Kotak Private Banking_0411_1780_1067555"), req("102", "Credit Manager_Housing Finance-Credit_Raipur", "Raipur, Chhattisgarh, India"), req("103", "Personal Banker-Inbound_Branch Banking-Service_Sirsa")] }] });
    };
    const known = new Set(["https://hcm.example.test/hcmUI/CandidateExperience/en/sites/CX/job/103"]);
    const res = await fetchCompanyBoard(company, { keywords: ["Wealth Manager"], knownUrls: known });
    expect(res.complete).toBe(false); // a window of the newest postings, never "everything", so nothing is closed
    const list = calls.filter((c) => c.url.includes("recruitingCEJobRequisitions?"));
    expect(list.map((c) => decodeURIComponent(new URL(c.url).searchParams.get("finder") ?? ""))).toEqual([
      "findReqs;siteNumber=CX,keyword=Wealth Manager,limit=50,sortBy=POSTING_DATES_DESC",
      "findReqs;siteNumber=CX,limit=200,offset=0,sortBy=POSTING_DATES_DESC",
    ]);
    // Only the new relevant title gets its full ad: 102 is not in the profile's field, 103 is already stored.
    const details = calls.filter((c) => c.url.includes("recruitingCEJobRequisitionDetails"));
    expect(details.map((c) => decodeURIComponent(new URL(c.url).searchParams.get("finder") ?? ""))).toEqual(['ById;Id="101",siteNumber=CX']);
    expect(res.jobs).toHaveLength(3);
    expect(res.jobs[0]).toMatchObject({
      externalId: "oracle:hcm.example.test:101",
      title: "Relationship Manager - HNI – Kotak Private Banking",
      companyName: "Test Bank",
      companyId: 7,
      locationRaw: "Mumbai, Maharashtra, India",
      sourceUrl: "https://hcm.example.test/hcmUI/CandidateExperience/en/sites/CX/job/101",
      applyUrl: "https://hcm.example.test/hcmUI/CandidateExperience/en/sites/CX/job/101",
      employmentType: "Full time",
      workModeHint: "office",
      responsibilities: ["Acquire HNI clients", "Cross-sell mutual funds and PMS"],
    });
    expect(res.jobs[0].description).toMatch(/HNI clients[\s\S]*5\+ years in wealth management/);
    expect(res.jobs[0].postedAt?.toISOString()).toBe("2026-12-02T08:19:40.000Z");
  });

  it("refuses an Oracle source without a career-site URL", async () => {
    const { companyBoardConfigured, fetchCompanyBoard } = await import("@/lib/sources/company-boards");
    expect(companyBoardConfigured({ atsType: "oracle", atsSlug: null, careersUrl: "https://hcm.example.test/careers" })).toBe(false);
    expect(companyBoardConfigured(company)).toBe(true);
    await expect(fetchCompanyBoard({ ...company, careersUrl: null })).rejects.toThrow(/Careers URL/);
  });

  it("reads every SmartRecruiters page, so closed roles can be told apart from unread ones", async () => {
    const { fetchCompanyBoard } = await import("@/lib/sources/company-boards");
    const posting = (i: number) => ({ id: `p${i}`, name: `Software Engineer ${i}`, releasedDate: "2026-12-01T00:00:00Z", location: { city: "Chennai", country: "in" } });
    respond = (url) => {
      const offset = Number(new URL(url).searchParams.get("offset"));
      return json({ totalFound: 150, offset, limit: 100, content: Array.from({ length: offset === 0 ? 100 : 50 }, (_, k) => posting(offset + k)) });
    };
    const res = await fetchCompanyBoard({ id: 3, name: "Big SaaS", atsType: "smartrecruiters", atsSlug: "bigsaas", careersUrl: null });
    expect(calls.map((c) => new URL(c.url).searchParams.get("offset"))).toEqual(["0", "100"]);
    expect(res.jobs).toHaveLength(150);
    expect(res.complete).toBe(true);
  });

  it("downloads SmartRecruiters ads only for new relevant roles the employer could hire for from India, within a per-scan budget", async () => {
    const { fetchCompanyBoard } = await import("@/lib/sources/company-boards");
    process.env.SMARTRECRUITERS_MAX_DETAILS = "2";
    try {
      const posting = (id: string, name: string, fullLocation: string) => ({ id, name, releasedDate: "2026-12-01T00:00:00Z", location: { fullLocation } });
      const isDetail = (url: string) => /\/postings\/[^/]+$/.test(new URL(url).pathname);
      respond = (url) =>
        isDetail(url)
          ? json({ jobAd: { sections: { jobDescription: { title: "Job description", text: "<p>KYC operations for consumer accounts.</p>" } } } })
          : json({
              totalFound: 6,
              content: [
                posting("a", "KYC Operations Team Lead", "Hyderabad, Telangana, India"),
                posting("b", "KYC Operations Team Lead", "London, United Kingdom"), // abroad and not remote: never downloaded
                posting("c", "Customer Support Specialist - Arabic", "Hyderabad, Telangana, India"), // needs Arabic: never downloaded
                posting("d", "FinCrime Operations Lead", "Hyderabad, Telangana, India"),
                posting("e", "Customer Operations Specialist", "Hyderabad, Telangana, India"), // over the budget: next scan
                posting("f", "Operations Analyst", "Hyderabad, Telangana, India"), // already stored
              ],
            });
      const company = { id: 9, name: "Global Pay", atsType: "smartrecruiters", atsSlug: "globalpay", careersUrl: null, isInternational: true };
      const res = await fetchCompanyBoard(company, { knownUrls: new Set(["https://jobs.smartrecruiters.com/globalpay/f"]) });
      expect(calls.filter((c) => isDetail(c.url)).map((c) => new URL(c.url).pathname.split("/").pop())).toEqual(["a", "d"]);
      // The deferred role is left out until a scan can read its full ad; it was never stored, so nothing is closed.
      expect(res.jobs.map((j) => j.sourceUrl.split("/").pop())).toEqual(["a", "b", "c", "d", "f"]);
      expect(res).toMatchObject({ complete: true, deferred: 1 });
      expect(res.jobs[0].description).toMatch(/KYC operations/);
      expect(res.jobs.find((j) => j.sourceUrl.endsWith("/b"))?.openToIndia).toBe(false); // dropped at ingest

      // Past the scan's deadline no download starts: all three new relevant roles wait for the next scan.
      calls = [];
      const late = await fetchCompanyBoard(company, { knownUrls: new Set(["https://jobs.smartrecruiters.com/globalpay/f"]), detailDeadline: Date.now() - 1 });
      expect(calls.filter((c) => isDetail(c.url))).toHaveLength(0);
      expect(late.jobs.map((j) => j.sourceUrl.split("/").pop())).toEqual(["b", "c", "f"]);
      expect(late.deferred).toBe(3);

      // Testing the source lists all six postings without downloading an ad.
      calls = [];
      const test = await fetchCompanyBoard(company, { listOnly: true });
      expect(calls.filter((c) => isDetail(c.url))).toHaveLength(0);
      expect(test.jobs).toHaveLength(6);
    } finally {
      delete process.env.SMARTRECRUITERS_MAX_DETAILS;
    }
  });

  it("reads a Lever ad whether it comes as plain text or only as HTML", async () => {
    const { fetchCompanyBoard } = await import("@/lib/sources/company-boards");
    const leverPosting = (id: string, text: string, ad: Record<string, unknown>) => ({
      id,
      text,
      hostedUrl: `https://jobs.lever.co/testpay/${id}`,
      applyUrl: `https://jobs.lever.co/testpay/${id}/apply`,
      createdAt: Date.parse("2026-12-01T00:00:00Z"),
      categories: { location: "Noida, Uttar Pradesh", commitment: "Full-time" },
      lists: [],
      ...ad,
    });
    respond = (url) =>
      url === "https://api.lever.co/v0/postings/testpay?mode=json"
        ? json([
            leverPosting("p1", "Operations Team Lead", {
              descriptionPlain: "Lead the payments operations team.",
              lists: [{ text: "What you will do", content: "<li>Own daily MIS</li><li>Handle escalations</li>" }],
              additionalPlain: "Hybrid, three days a week.",
            }),
            // As Lever serves some postings: the plain-text fields are empty and the ad is only in HTML.
            leverPosting("p2", "Risk Management - Commodities", {
              descriptionPlain: "",
              description: "<div><b>About the role</b></div><ul><li>Monitor BOD/EOD risk for commodity trading</li></ul>",
              additionalPlain: "",
              additional: "<div>5-8 years in broking risk.</div>",
            }),
          ])
        : new Response("not found", { status: 404 });
    const res = await fetchCompanyBoard({ id: 5, name: "Test Pay", atsType: "lever", atsSlug: "testpay", careersUrl: null });
    expect(res.jobs.map((j) => j.title)).toEqual(["Operations Team Lead", "Risk Management - Commodities"]);
    expect(res.jobs[0].description).toMatch(/payments operations team[\s\S]*Own daily MIS[\s\S]*three days a week/);
    expect(res.jobs[0].responsibilities).toEqual(["Own daily MIS", "Handle escalations"]);
    expect(res.jobs[1].description).toMatch(/About the role[\s\S]*Monitor BOD\/EOD risk for commodity trading[\s\S]*5-8 years in broking risk/);
    expect(res.jobs[1].description).not.toMatch(/<[a-z]/i);
  });

  it("keeps an Oracle listing's summary when the employer published the role without ad text", async () => {
    const { fetchCompanyBoard } = await import("@/lib/sources/company-boards");
    // As Kotak serves some new postings: the full-ad record exists, but every text field is empty.
    respond = (url) =>
      url.includes("recruitingCEJobRequisitionDetails")
        ? json({ items: [{ ExternalDescriptionStr: "", ExternalResponsibilitiesStr: "", ExternalQualificationsStr: "" }] })
        : json({ items: [{ TotalJobsCount: 1, requisitionList: [{ ...req("301", "Operations Team Lead_Branch Banking"), ShortDescriptionStr: "Branch operations team lead" }] }] });
    const res = await fetchCompanyBoard(company, { keywords: [] });
    expect(calls.filter((c) => c.url.includes("recruitingCEJobRequisitionDetails"))).toHaveLength(1);
    expect(res.jobs.map((j) => [j.title, j.description])).toEqual([["Operations Team Lead – Branch Banking", "Branch operations team lead"]]);
  });

  it("leaves new relevant Oracle roles beyond the per-scan budget for the next scan", async () => {
    const { fetchCompanyBoard } = await import("@/lib/sources/company-boards");
    process.env.ORACLE_MAX_DETAILS = "1";
    try {
      respond = (url) =>
        url.includes("recruitingCEJobRequisitionDetails")
          ? json({ items: [{ ExternalDescriptionStr: "<p>Wealth desk for HNI clients.</p>" }] })
          : json({
              items: [
                {
                  TotalJobsCount: 3,
                  requisitionList: [req("201", "Relationship Manager_Wealth"), req("202", "Client Servicing Manager_Wealth"), req("203", "Credit Manager_Housing Finance")],
                },
              ],
            });
      const res = await fetchCompanyBoard(company, { keywords: [] });
      expect(calls.filter((c) => c.url.includes("recruitingCEJobRequisitionDetails"))).toHaveLength(1);
      // 202 waits for the next scan rather than being stored without its ad; 203 is outside the field and needs no ad.
      expect(res.jobs.map((j) => j.externalId)).toEqual(["oracle:hcm.example.test:201", "oracle:hcm.example.test:203"]);
      expect(res).toMatchObject({ complete: false, deferred: 1 });
      expect(res.jobs[0].description).toMatch(/Wealth desk/);
    } finally {
      delete process.env.ORACLE_MAX_DETAILS;
    }
  });

  it("starts no full-ad download after the scan's deadline, and none when only testing a source", async () => {
    const { fetchCompanyBoard } = await import("@/lib/sources/company-boards");
    const isDetail = (url: string) => url.includes("recruitingCEJobRequisitionDetails");
    respond = (url) =>
      isDetail(url)
        ? json({ items: [{ ExternalDescriptionStr: "<p>Wealth desk for HNI clients.</p>" }] })
        : json({
            items: [
              {
                TotalJobsCount: 3,
                requisitionList: [req("201", "Relationship Manager_Wealth"), req("202", "Client Servicing Manager_Wealth"), req("203", "Credit Manager_Housing Finance")],
              },
            ],
          });

    // Out of time: the two relevant roles wait for the next scan; the listing itself is still returned.
    const late = await fetchCompanyBoard(company, { keywords: [], detailDeadline: Date.now() - 1 });
    expect(calls.filter((c) => isDetail(c.url))).toHaveLength(0);
    expect(late.jobs.map((j) => j.externalId)).toEqual(["oracle:hcm.example.test:203"]);
    expect(late.deferred).toBe(2);

    // Testing a careers source counts every posting without downloading a single ad.
    calls = [];
    const test = await fetchCompanyBoard(company, { keywords: [], listOnly: true });
    expect(calls.filter((c) => isDetail(c.url))).toHaveLength(0);
    expect(test.jobs).toHaveLength(3);
    expect(test.deferred).toBe(0);

    // A role outside the field's titles that the scan would still store gets its ad too, judged on its listing.
    calls = [];
    const seenByScan: string[] = [];
    const wouldKeep = (listing: { title: string; description?: string | null; sourceUrl: string }) => {
      seenByScan.push(`${listing.title}|${listing.description ?? ""}`);
      return listing.title.startsWith("Credit Manager");
    };
    const kept = await fetchCompanyBoard(company, { keywords: [], wouldKeep });
    expect(calls.filter((c) => isDetail(c.url))).toHaveLength(3);
    expect(kept.jobs.every((j) => /Wealth desk/.test(j.description ?? ""))).toBe(true);
    expect(seenByScan).toContain("Credit Manager – Housing Finance|"); // cleaned title, no ad yet
  });

  it("for an international employer, keeps India roles and remote roles open to India, and marks the rest", async () => {
    const { markIndiaEligibility } = await import("@/lib/sources/company-boards");
    const j = (locationRaw: string, workModeHint: string | null = null): RawJob => ({ title: "Operations Lead", companyName: "Global Co", sourceUrl: "https://x.test/1", locationRaw, workModeHint });
    const out = markIndiaEligibility([j("Bengaluru"), j("Home based - Worldwide"), j("Remote Roles - APAC"), j("SF, NYC, CHI"), j("Home based - EMEA"), j("Remote - India")]);
    expect(out.map((o) => [o.openToIndia, o.region ?? null])).toEqual([
      [undefined, null],
      [true, "Worldwide"],
      [true, "APAC"],
      [false, null],
      [false, null],
      [undefined, null],
    ]);
  });
});

describe("storing international remote jobs", () => {
  const raw = (over: Partial<RawJob> = {}): RawJob => ({
    title: "Client Onboarding Team Lead",
    companyName: "Acme Markets",
    locationRaw: "Remote (Worldwide)",
    description: "Trading platform. CTC 12 LPA equivalent paid in USD.",
    sourceUrl: "https://himalayas.app/companies/acme/jobs/1",
    applyUrl: "https://himalayas.app/companies/acme/jobs/1?utm_source=api",
    openToIndia: true,
    region: "Worldwide",
    workModeHint: "remote",
    ...over,
  });

  it("keeps the region as the job's country and the apply link exactly as given", async () => {
    const { normalizeRawJob } = await import("@/lib/ingest");
    const n = normalizeRawJob(raw(), "himalayas", "Himalayas", { internationalRemote: true });
    expect(n).toMatchObject({
      country: "Worldwide",
      city: null,
      workMode: "remote",
      applyUrl: "https://himalayas.app/companies/acme/jobs/1?utm_source=api",
      sourceUrl: "https://himalayas.app/companies/acme/jobs/1",
      // No rupee figure is read out of the ad text of a role paid from abroad.
      salaryMaxLpa: null,
      salaryType: "undisclosed",
    });
  });

  it("treats an India-only remote role as an Indian job, and rejects roles someone in India cannot take", async () => {
    const { normalizeRawJob } = await import("@/lib/ingest");
    expect(normalizeRawJob(raw({ region: "India", locationRaw: "Remote (India)" }), "himalayas", "Himalayas")).toMatchObject({ country: "India", workMode: "remote" });
    expect(normalizeRawJob(raw(), "himalayas", "Himalayas", { internationalRemote: false })).toEqual({ rejected: "international remote jobs turned off" });
    expect(normalizeRawJob(raw({ openToIndia: false, region: null, locationRaw: "SF, NYC" }), "company_boards", "Stripe careers")).toEqual({
      rejected: "not open to applicants in India",
    });
    expect(normalizeRawJob(raw({ openToIndia: false, region: null, locationRaw: "Bengaluru" }), "company_boards", "Stripe careers")).toMatchObject({ country: "India", city: "Bengaluru" });
    expect(normalizeRawJob(raw({ openToIndia: undefined, region: null, locationRaw: "London, United Kingdom", workModeHint: null }), "adzuna", "Adzuna")).toEqual({
      rejected: "outside India",
    });
  });
});

describe("matching international remote roles", () => {
  const prefs = { ...DEFAULT_PREFERENCES };
  const job = {
    title: "Client Onboarding Team Lead",
    companyName: "Acme Markets",
    description: "Fintech trading platform. Lead client onboarding: KYC/AML checks, account opening, escalations. 5+ years in broking operations.",
    workMode: "remote",
    country: "Worldwide",
    city: null,
  };

  it("counts a role open to India as a full location fit and says the employer is abroad", () => {
    const m = ruleMatch(job, DEFAULT_PROFILE, prefs, DEFAULT_CATEGORIES);
    expect(m.breakdown.location).toBe(1);
    expect(m.reasons).toContain("Remote role open to applicants in India (Worldwide); the employer is abroad.");
    const off = ruleMatch(job, DEFAULT_PROFILE, { ...prefs, internationalRemote: false }, DEFAULT_CATEGORIES);
    expect(off.breakdown.location).toBe(0.1);
  });

  it("treats a role that needs a foreign language as off-profile", () => {
    const m = ruleMatch({ ...job, title: "German Speaking Customer Support Team Lead" }, DEFAULT_PROFILE, prefs, DEFAULT_CATEGORIES);
    expect(m.breakdown.responsibilities).toBe(0);
    expect(m.score).toBeLessThanOrEqual(30);
  });

  it("says when a salary was converted from another currency", () => {
    const m = ruleMatch(
      { ...job, salaryMinLpa: 27.8, salaryMaxLpa: 37, salaryType: "advertised", salaryRaw: "USD 30,000–40,000/yr (≈₹92.50/USD, ECB 2026-12-01)" },
      DEFAULT_PROFILE,
      prefs,
      DEFAULT_CATEGORIES,
    );
    expect(m.salaryAssessment).toBe(
      "Advertised range reaches your preferred ₹10 LPA+. Converted from USD 30,000–40,000/yr (≈₹92.50/USD, ECB 2026-12-01).",
    );
  });
});
