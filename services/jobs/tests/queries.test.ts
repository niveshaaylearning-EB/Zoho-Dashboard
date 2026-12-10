import { beforeAll, describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { setupTestDatabase } from "./test-db";

// List queries behave the same on the embedded PGlite database and on PostgreSQL through postgres-js (the hub's
// shared database). Run with JOBS_TEST_DATABASE_URL set to cover the second (see tests/test-db.ts).
setupTestDatabase("queries");
delete process.env.ANTHROPIC_API_KEY;
(globalThis as { __jobsDb?: unknown }).__jobsDb = undefined;

const DAY = 86400000;
// Byte-order ("C" collation) sorting: capitals, then "_", then lower case, then accented letters.
const NAMES = ["éclair", "upGrad", "Zeta", "_x", "alpha", "Alpha Co", "Beta", "acme", "Zerodha"];

describe("job list queries", () => {
  let db: Awaited<ReturnType<typeof import("@/db").getDb>>;
  let schema: typeof import("@/db/schema");
  let q: typeof import("@/lib/queries");

  beforeAll(async () => {
    ({ schema } = await import("@/db"));
    db = await (await import("@/db")).getDb();
    q = await import("@/lib/queries");
    const now = Date.now();
    await db.insert(schema.jobs).values(
      NAMES.map((name, i) => ({
        sourceKey: `src_${i}`,
        sourceName: name,
        sourceUrl: `https://example.test/jobs/${i}`,
        fingerprint: `fp-${i}`,
        title: "Wealth Operations Manager",
        companyName: name,
        city: name,
        // Posted 0, 2, 4, ... 16 days ago.
        postedAt: new Date(now - i * 2 * DAY - 60000),
      })),
    );
  });

  it("never sends a raw Date for the 'Date posted' filter (postgres-js can't serialise one)", () => {
    const dialect = new PgDialect();
    for (const posted of ["1", "3", "7", "15", "30"]) {
      const where = q.buildJobWhere({ posted })!;
      const { params } = dialect.sqlToQuery(where);
      expect(params.some((p) => p instanceof Date)).toBe(false);
    }
  });

  it("filters by 'Date posted' (Last 24 hours / 3 / 7 / 15 / 30 days, and today)", async () => {
    const count = async (posted: string) => (await q.searchJobs({ posted, status: "all" })).total;
    expect(await count("0")).toBe(1);
    expect(await count("1")).toBe(1);
    expect(await count("3")).toBe(2);
    expect(await count("7")).toBe(4);
    expect(await count("15")).toBe(8);
    expect(await count("30")).toBe(9);
    // The dashboard tiles' links.
    expect((await q.searchJobs({ posted: "7", sort: "newest" })).rows.map((r) => r.companyName)).toEqual(["éclair", "upGrad", "Zeta", "_x"]);
  });

  it("sorts text byte by byte, as PGlite did", async () => {
    const expected = [...NAMES].sort((a, b) => (Buffer.compare(Buffer.from(a), Buffer.from(b))));
    expect(expected).toEqual(["Alpha Co", "Beta", "Zerodha", "Zeta", "_x", "acme", "alpha", "upGrad", "éclair"]);
    expect((await q.searchJobs({ sort: "company", status: "all" })).rows.map((r) => r.companyName)).toEqual(expected);
    const opts = await q.filterOptions();
    expect(opts.sources.map((s) => s.name)).toEqual(expected);
    expect(opts.cities).toEqual(expected);
  });

  it("counts IST days in UTC whatever the server's time zone", async () => {
    const kpis = await q.dashboardKpis();
    expect(kpis.today).toBe(9);
    // Yesterday 20:00 IST: the +05:30 day shift crosses midnight if the session isn't UTC.
    const istToday = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    const lateYesterday = new Date(Date.parse(`${istToday}T20:00:00+05:30`) - DAY);
    await db.insert(schema.jobs).values({
      sourceKey: "late",
      sourceName: "Late",
      sourceUrl: "https://example.test/jobs/late",
      fingerprint: "fp-late",
      title: "Wealth Operations Manager",
      companyName: "Late",
      discoveredAt: lateYesterday,
    });
    const perDay = await q.jobsPerDay(3);
    expect(perDay.map((d) => d.count)).toEqual([0, 1, 9]);
    expect((await q.dashboardKpis()).today).toBe(9);
  });
});
