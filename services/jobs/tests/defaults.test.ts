import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Upgrading an existing install's built-in company list, on an isolated throwaway database.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobs-defaults-"));
process.env.PGLITE_DIR = dir;
delete process.env.DATABASE_URL;
(globalThis as { __jobsDb?: unknown }).__jobsDb = undefined;

describe("built-in company list", () => {
  let db: Awaited<ReturnType<typeof import("@/db").getDb>>;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let inArray: typeof import("drizzle-orm").inArray;
  const byName = async (n: string) => (await db.select().from(schema.companies).where(eq(schema.companies.name, n)))[0];
  const rerun = async () => (await import("@/db/defaults")).ensureDefaults(db as never);

  beforeAll(async () => {
    ({ schema } = await import("@/db"));
    db = await (await import("@/db")).getDb();
    ({ eq, inArray } = await import("drizzle-orm"));
  });

  it("seeds a new install with every company and careers source, at the current revision", async () => {
    const { DEFAULT_COMPANIES, DEFAULTS_REVISION } = await import("@/lib/defaults-data");
    expect(await db.select().from(schema.companies)).toHaveLength(DEFAULT_COMPANIES.length);
    expect((await db.select().from(schema.searchPreferences))[0].defaultsRevision).toBe(DEFAULTS_REVISION);
    expect(await byName("Kotak Mahindra Bank")).toMatchObject({ atsType: "oracle", isMonitored: true, isPreferred: true });
    expect(await byName("Stripe")).toMatchObject({ atsType: "greenhouse", atsSlug: "stripe", isInternational: true, isMonitored: true, isPreferred: false });
    expect((await byName("HDFC Bank"))?.notes).toMatch(/RippleHire/);
    // Every monitored company has a source the app can read.
    const { companyBoardConfigured } = await import("@/lib/sources/company-boards");
    const monitored = await db.select().from(schema.companies).where(eq(schema.companies.isMonitored, true));
    expect(monitored.every(companyBoardConfigured)).toBe(true);
  });

  it("upgrades an older install once, filling only empty fields and never re-adding a deleted company", async () => {
    const c = schema.companies;
    // Make this database look like a revision-1 install, with some edits of its own.
    await db.delete(c).where(inArray(c.name, ["Paytm", "Canonical", "Stripe", "Zerodha"]));
    await db.update(c).set({ atsType: null, careersUrl: null, notes: null, isMonitored: false }).where(eq(c.name, "Kotak Mahindra Bank"));
    await db.update(c).set({ notes: "Spoke to HR on 1 Dec" }).where(eq(c.name, "HDFC Bank"));
    await db.update(c).set({ careersUrl: "https://example.test/my-own-link", notes: null }).where(eq(c.name, "Axis Bank"));
    await db.update(schema.searchPreferences).set({ defaultsRevision: 1 });

    await rerun();
    expect(await byName("Paytm")).toMatchObject({ atsType: "lever", atsSlug: "paytm", isMonitored: true });
    expect(await byName("Canonical")).toMatchObject({ atsType: "greenhouse", isInternational: true, isMonitored: true });
    expect(await byName("Stripe")).toBeDefined();
    expect(await byName("Zerodha")).toBeUndefined(); // deleted before the upgrade: stays deleted
    expect(await byName("Kotak Mahindra Bank")).toMatchObject({
      atsType: "oracle",
      isMonitored: true,
      careersUrl: "https://hcbt.fa.em2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX",
    });
    expect((await byName("HDFC Bank"))?.notes).toBe("Spoke to HR on 1 Dec");
    expect(await byName("Axis Bank")).toMatchObject({ careersUrl: "https://example.test/my-own-link", notes: expect.stringMatching(/RippleHire/) });
    expect((await db.select().from(schema.searchPreferences))[0].defaultsRevision).toBe(2);

    // Applied once only: a company deleted after the upgrade is not brought back on the next start.
    await db.delete(c).where(eq(c.name, "Canonical"));
    await rerun();
    expect(await byName("Canonical")).toBeUndefined();
  });

  it("adds the international remote boards as automated, enabled sources", async () => {
    const rows = await db.select().from(schema.jobSources).where(inArray(schema.jobSources.key, ["himalayas", "weworkremotely", "jobicy"]));
    expect(rows.map((r) => [r.key, r.access, r.enabled]).sort()).toEqual([
      ["himalayas", "automated", true],
      ["jobicy", "automated", true],
      ["weworkremotely", "automated", true],
    ]);
    expect((await db.select().from(schema.searchPreferences))[0].internationalRemote).toBe(true);
  });
});
