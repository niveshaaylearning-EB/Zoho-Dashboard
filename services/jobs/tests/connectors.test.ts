import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ConnectorContext } from "@/lib/sources/types";

// Connector request building and response mapping, with the network stubbed.
// The responses below follow each provider's documented shape; they are test fixtures only.
type Call = { url: string; init?: RequestInit };
let calls: Call[] = [];
let respond: (url: string, init?: RequestInit) => Response = () => new Response("unexpected", { status: 500 });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeAll(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push({ url, init });
      return respond(url, init);
    }),
  );
  process.env.ADZUNA_APP_ID = "test-id";
  process.env.ADZUNA_APP_KEY = "test-key";
  process.env.JOOBLE_API_KEY = "test-jooble";
  process.env.SERPAPI_API_KEY = "test-serp";
});
afterEach(() => {
  calls = [];
});

const ctx = (titles: string[], config: Record<string, unknown> = {}): ConnectorContext => ({
  queries: titles.map((title) => ({ title, categoryKey: "test" })),
  config,
  log: () => {},
});

describe("Adzuna", () => {
  it("rotates queries, builds the documented request and keeps predicted salaries marked as estimates", async () => {
    const { runAdzuna } = await import("@/lib/sources/aggregators");
    respond = (url) =>
      new URL(url).searchParams.get("what") === "KYC Analyst"
        ? json({
            results: [
              {
                id: "4123",
                title: "<strong>KYC</strong> Analyst",
                description: "KYC and AML checks for a broking firm…",
                created: "2026-11-30T10:00:00Z",
                redirect_url: "https://www.adzuna.in/land/ad/4123?se=abc",
                company: { display_name: "Acme Wealth" },
                location: { display_name: "Mumbai, Maharashtra" },
                salary_min: 600000,
                salary_max: 900000,
                salary_is_predicted: "1",
                contract_time: "full_time",
              },
            ],
          })
        : json({ results: [] });
    const res = await runAdzuna(ctx(["Operations Manager – Wealth", "Client Onboarding Lead", "KYC Analyst"], { queriesPerScan: 2, cursor: 2 }));
    expect(calls.map((c) => new URL(c.url).searchParams.get("what"))).toEqual(["KYC Analyst", "Operations Manager Wealth"]);
    const u = new URL(calls[0].url);
    expect(u.origin + u.pathname).toBe("https://api.adzuna.com/v1/api/jobs/in/search/1");
    expect(u.searchParams.get("results_per_page")).toBe("50");
    expect(u.searchParams.get("max_days_old")).toBe("30");
    expect(res.nextConfig).toEqual({ cursor: 1 });
    expect(res.jobs).toHaveLength(1);
    expect(res.jobs[0]).toMatchObject({
      externalId: "adzuna:4123",
      title: "KYC Analyst",
      companyName: "Acme Wealth",
      sourceUrl: "https://www.adzuna.in/land/ad/4123?se=abc",
      salaryMinLpa: 6,
      salaryMaxLpa: 9,
      salaryIsEstimated: true,
    });
  });

  it("fails the whole source on an authentication error, but only warns when one query fails", async () => {
    const { runAdzuna } = await import("@/lib/sources/aggregators");
    respond = () => json({ exception: "AUTH_FAIL" }, 401);
    await expect(runAdzuna(ctx(["KYC Analyst"]))).rejects.toThrow(/HTTP 401/);
    respond = (url) => (new URL(url).searchParams.get("what") === "A" ? json({ results: [] }) : new Response("busy", { status: 503 }));
    const res = await runAdzuna(ctx(["A", "B"]));
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings?.[0]).toMatch(/Adzuna "B": HTTP 503/);
  });
});

describe("Jooble", () => {
  it("posts the documented JSON body and maps results without inventing salary", async () => {
    const { runJooble } = await import("@/lib/sources/aggregators");
    respond = () =>
      json({
        totalCount: 1,
        jobs: [
          {
            id: 987654321,
            title: "Client Onboarding <b>Lead</b>",
            location: "Surat, Gujarat",
            snippet: "&nbsp;Client onboarding, KYC and account opening…",
            salary: "",
            source: "example-board.test",
            type: "Full-time",
            link: "https://jooble.org/desc/987654321",
            company: "Beta Securities",
            updated: "2026-11-29T00:00:00.0000000",
          },
        ],
      });
    const res = await runJooble(ctx(["Client Onboarding Lead"], { location: "Surat" }));
    expect(calls[0].url).toBe("https://jooble.org/api/test-jooble");
    expect(calls[0].init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ keywords: "Client Onboarding Lead", location: "Surat", page: "1" });
    expect(res.jobs[0]).toMatchObject({ title: "Client Onboarding Lead", companyName: "Beta Securities", sourceUrl: "https://jooble.org/desc/987654321", salaryText: null });
  });
});

describe("Google Jobs via SerpApi", () => {
  it("keeps only results with a real link and reads posted date, schedule and remote flag", async () => {
    const { runSerpApi } = await import("@/lib/sources/aggregators");
    respond = () =>
      json({
        jobs_results: [
          {
            title: "Wealth Operations Manager",
            company_name: "Gamma Capital",
            location: "Ahmedabad, Gujarat, India",
            via: "LinkedIn",
            description: "Lead wealth operations.",
            job_id: "eyJqb2JfdGl0bGUiOiJ0ZXN0In0=",
            apply_options: [{ title: "LinkedIn", link: "https://www.linkedin.com/jobs/view/1234567890" }],
            job_highlights: [{ title: "Responsibilities", items: ["Own MIS reporting"] }],
            detected_extensions: { posted_at: "3 days ago", schedule_type: "Full-time", work_from_home: true },
          },
          { title: "Listing without any link", company_name: "Nowhere Ltd" },
        ],
      });
    const res = await runSerpApi(ctx(["Wealth Operations Manager"]));
    const u = new URL(calls[0].url);
    expect(u.searchParams.get("engine")).toBe("google_jobs");
    expect(u.searchParams.get("gl")).toBe("in");
    expect(res.jobs).toHaveLength(1);
    expect(res.jobs[0]).toMatchObject({
      title: "Wealth Operations Manager",
      sourceUrl: "https://www.linkedin.com/jobs/view/1234567890",
      responsibilities: ["Own MIS reporting"],
      employmentType: "Full-time",
      workModeHint: "remote",
    });
    const ageDays = (Date.now() - res.jobs[0].postedAt!.getTime()) / 86400000;
    expect(ageDays).toBeGreaterThan(2.9);
    expect(ageDays).toBeLessThan(3.1);
  });

  it("treats 'no results' as an empty answer, not a failure", async () => {
    const { runSerpApi } = await import("@/lib/sources/aggregators");
    respond = () => json({ error: "Google hasn't returned any results for this query." });
    const res = await runSerpApi(ctx(["Very Rare Title"]));
    expect(res.jobs).toHaveLength(0);
    expect(res.warnings).toHaveLength(0);
  });
});

describe("RSS / Atom feeds", () => {
  const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Jobs</title>
    <item><title>Operations Manager at Gamma Capital</title><link>https://gamma.test/jobs/1</link><guid isPermaLink="false">9007199254740993</guid><description>&lt;p&gt;KYC operations&lt;/p&gt;</description><pubDate>Mon, 30 Nov 2026 10:00:00 GMT</pubDate></item>
    <item><title>KYC Analyst | Gamma Capital</title><link>https://gamma.test/jobs/2</link><guid isPermaLink="false">9007199254740995</guid><description>Checks</description></item>
    <item><title>Item without a link</title></item>
  </channel></rss>`;
  const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Jobs</title>
    <entry><title type="html">Wealth Associate at Delta Advisors</title><link rel="self" href="https://delta.test/api/1"/><link rel="alternate" href="https://delta.test/jobs/1"/>
      <id>tag:delta.test,2026:1</id><updated>2026-11-28T09:00:00Z</updated><content type="html">&lt;p&gt;Client onboarding&lt;/p&gt;</content><author><name>Delta Advisors</name></author></entry>
  </feed>`;

  it("reads RSS 2.0 and Atom, keeping exact ids, the right link and HTML content as text", async () => {
    const { runRss } = await import("@/lib/sources/aggregators");
    respond = (url) => new Response(url.includes("gamma") ? rss : atom, { status: 200, headers: { "content-type": "application/xml" } });
    const res = await runRss(ctx([], { feeds: ["https://gamma.test/feed.xml", "https://delta.test/atom.xml"] }));
    expect(res.jobs.map((j) => j.externalId)).toEqual(["9007199254740993", "9007199254740995", "tag:delta.test,2026:1"]);
    expect(res.jobs[0]).toMatchObject({ title: "Operations Manager", companyName: "Gamma Capital", sourceUrl: "https://gamma.test/jobs/1", description: "KYC operations" });
    expect(res.jobs[0].postedAt?.toISOString()).toBe("2026-11-30T10:00:00.000Z");
    expect(res.jobs[1]).toMatchObject({ title: "KYC Analyst", companyName: "Gamma Capital" });
    expect(res.jobs[2]).toMatchObject({ title: "Wealth Associate", companyName: "Delta Advisors", sourceUrl: "https://delta.test/jobs/1", description: "Client onboarding" });
  });

  it("warns for one broken feed and fails only when every feed fails", async () => {
    const { runRss } = await import("@/lib/sources/aggregators");
    respond = (url) => (url.includes("gamma") ? new Response(rss, { status: 200 }) : new Response("gone", { status: 404 }));
    const res = await runRss(ctx([], { feeds: ["https://gamma.test/feed.xml", "https://broken.test/feed.xml"] }));
    expect(res.jobs).toHaveLength(2);
    expect(res.warnings?.[0]).toMatch(/broken\.test.*HTTP 404/);
    respond = () => new Response("gone", { status: 404 });
    await expect(runRss(ctx([], { feeds: ["https://broken.test/feed.xml"] }))).rejects.toThrow(/HTTP 404/);
  });
});
