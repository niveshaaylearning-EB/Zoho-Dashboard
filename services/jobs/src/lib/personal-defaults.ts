import "server-only";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_PREFERENCES, DEFAULT_PROFILE } from "@/lib/defaults-data";

/**
 * The candidate's own starting profile and salary preferences (used when the database has none yet:
 * a fresh database, or a restored backup without a profile). They are personal, so they are not in the
 * code (this repository is public) but in .data/personal-defaults.json, which git ignores:
 *   { "profile": { ...DEFAULT_PROFILE fields }, "preferences": { ...DEFAULT_PREFERENCES fields } }
 * Without that file the blank defaults in defaults-data.ts are used. JOBS_PERSONAL_DEFAULTS can point
 * at the file elsewhere.
 */
type Personal = { profile?: Partial<typeof DEFAULT_PROFILE>; preferences?: Partial<typeof DEFAULT_PREFERENCES> };

let cached: Personal | null = null;

function personal(): Personal {
  if (cached) return cached;
  if (process.env.VITEST) return (cached = {}); // tests use their own made-up profile
  const file = process.env.JOBS_PERSONAL_DEFAULTS || path.join(process.cwd(), ".data", "personal-defaults.json");
  try {
    cached = JSON.parse(fs.readFileSync(file, "utf8")) as Personal;
  } catch {
    cached = {};
  }
  return cached;
}

export function defaultProfile(): typeof DEFAULT_PROFILE {
  return { ...DEFAULT_PROFILE, ...(personal().profile ?? {}) };
}

export function defaultPreferences(): typeof DEFAULT_PREFERENCES {
  return { ...DEFAULT_PREFERENCES, ...(personal().preferences ?? {}) };
}
