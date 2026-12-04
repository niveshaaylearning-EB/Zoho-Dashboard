import "server-only";
import { asc, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { DEFAULT_NOTIFICATION_PREFS, DEFAULT_PREFERENCES, DEFAULT_PROFILE, DEFAULT_WEIGHTS } from "@/lib/defaults-data";

export async function getProfile() {
  const db = await getDb();
  const [row] = await db.select().from(schema.candidateProfile).where(eq(schema.candidateProfile.id, 1));
  return row ?? { id: 1, ...DEFAULT_PROFILE, email: "", phone: "", currentLocation: "", currentCtcLpa: null, updatedAt: new Date() };
}

export async function getPrefs() {
  const db = await getDb();
  const [row] = await db.select().from(schema.searchPreferences).where(eq(schema.searchPreferences.id, 1));
  const base = row ?? ({ id: 1, ...DEFAULT_PREFERENCES } as typeof schema.searchPreferences.$inferSelect);
  return {
    ...base,
    scoringWeights: { ...DEFAULT_WEIGHTS, ...(base.scoringWeights ?? {}) },
    notificationPrefs: { ...DEFAULT_NOTIFICATION_PREFS, ...(base.notificationPrefs ?? {}) },
  };
}

export async function getCategories() {
  const db = await getDb();
  return db.select().from(schema.searchCategories).orderBy(asc(schema.searchCategories.sortOrder), asc(schema.searchCategories.id));
}

export type Prefs = Awaited<ReturnType<typeof getPrefs>>;
export type Profile = Awaited<ReturnType<typeof getProfile>>;
