import { eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "./schema";
import {
  DEFAULT_CATEGORIES,
  DEFAULT_COMPANIES,
  DEFAULTS_REVISION,
  type DefaultCompany,
} from "@/lib/defaults-data";
import { defaultPreferences, defaultProfile } from "@/lib/personal-defaults";
import { SOURCE_DEFS } from "@/lib/sources/registry";
import { normalizeCompany } from "@/lib/parse/normalize";

type Db = PostgresJsDatabase<typeof schema>;

const companyRow = (c: DefaultCompany) => ({
  name: c.name,
  normalizedName: normalizeCompany(c.name),
  industry: c.industry,
  website: c.website,
  careersUrl: c.careersUrl ?? null,
  atsType: c.atsType ?? null,
  atsSlug: c.atsSlug ?? null,
  notes: c.notes ?? null,
  isPreferred: c.isPreferred ?? true,
  isMonitored: c.isMonitored ?? false,
  isInternational: c.isInternational ?? false,
});

/**
 * First-run setup. Profile, preferences, categories and target companies are seeded once
 * (when no profile exists yet) so later edits or deletions are never overwritten.
 * Source definitions are added if missing, so new connectors show up after upgrades.
 * Later additions to the company list arrive through numbered revisions, each applied once (upgradeCompanies).
 */
export async function ensureDefaults(db: Db) {
  const existing = await db.select({ id: schema.candidateProfile.id }).from(schema.candidateProfile).limit(1);
  if (existing.length === 0) {
    await db.transaction(async (tx) => {
      await tx.insert(schema.candidateProfile).values({ id: 1, ...defaultProfile() }).onConflictDoNothing();
      await tx
        .insert(schema.searchPreferences)
        .values({ id: 1, ...defaultPreferences(), defaultsRevision: DEFAULTS_REVISION })
        .onConflictDoNothing();
      await tx
        .insert(schema.searchCategories)
        .values(DEFAULT_CATEGORIES.map((c, i) => ({ ...c, sortOrder: i })))
        .onConflictDoNothing();
      await tx.insert(schema.companies).values(DEFAULT_COMPANIES.map(companyRow)).onConflictDoNothing();
    });
  }
  const prefs = await db
    .select({ id: schema.searchPreferences.id, rev: schema.searchPreferences.defaultsRevision })
    .from(schema.searchPreferences)
    .where(eq(schema.searchPreferences.id, 1));
  if (prefs.length === 0) {
    await db.insert(schema.searchPreferences).values({ id: 1, ...defaultPreferences(), defaultsRevision: DEFAULTS_REVISION }).onConflictDoNothing();
  } else if (prefs[0].rev < DEFAULTS_REVISION) {
    await upgradeCompanies(db, prefs[0].rev);
  }
  const sources = await db.select({ key: schema.jobSources.key }).from(schema.jobSources);
  const have = new Set(sources.map((s) => s.key));
  const missing = SOURCE_DEFS.filter((s) => !have.has(s.key));
  if (missing.length) {
    await db
      .insert(schema.jobSources)
      .values(
        missing.map((s) => ({
          key: s.key,
          name: s.name,
          kind: s.kind,
          access: s.access,
          website: s.website,
          notes: s.notes,
          config: s.defaultConfig ?? {},
          enabled: s.access !== "manual_only",
        })),
      )
      .onConflictDoNothing();
  }
}

/**
 * Bring an existing install's company list up to DEFAULTS_REVISION, once.
 * Companies added by a newer revision are inserted unless one with the same name exists; existing companies only get
 * fields that are still empty (careers link, careers source, notes), so nothing you edited is overwritten, and a
 * company you deleted is not brought back.
 */
async function upgradeCompanies(db: Db, from: number) {
  await db.transaction(async (tx) => {
    for (const c of DEFAULT_COMPANIES) {
      const row = companyRow(c);
      const [cur] = await tx.select().from(schema.companies).where(eq(schema.companies.normalizedName, row.normalizedName));
      if (!cur) {
        if ((c.since ?? 1) > from) await tx.insert(schema.companies).values(row).onConflictDoNothing();
        continue;
      }
      const patch: Partial<typeof schema.companies.$inferInsert> = {};
      if (!cur.careersUrl && row.careersUrl) patch.careersUrl = row.careersUrl;
      if (!cur.notes && row.notes) patch.notes = row.notes;
      if (!cur.industry && row.industry) patch.industry = row.industry;
      if (!cur.website && row.website) patch.website = row.website;
      if (row.isInternational && !cur.isInternational) patch.isInternational = true;
      // A careers source is added only where none is set and, for URL-based sources, the careers link is ours.
      const urlBased = row.atsType === "oracle" || row.atsType === "careerpage";
      if (!cur.atsType && row.atsType && (!urlBased || !cur.careersUrl || cur.careersUrl === row.careersUrl)) {
        patch.atsType = row.atsType;
        patch.atsSlug = row.atsSlug;
        if (urlBased) patch.careersUrl = row.careersUrl;
        if (row.isMonitored) patch.isMonitored = true;
      }
      if (Object.keys(patch).length) await tx.update(schema.companies).set({ ...patch, updatedAt: new Date() }).where(eq(schema.companies.id, cur.id));
    }
    await tx.update(schema.searchPreferences).set({ defaultsRevision: DEFAULTS_REVISION }).where(eq(schema.searchPreferences.id, 1));
  });
}
