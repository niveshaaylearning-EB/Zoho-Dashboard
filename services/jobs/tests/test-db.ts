import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";

/**
 * Gives the calling test file a throwaway database of its own. Call it at the top of the file, before
 * anything imports "@/db".
 *
 * Default: an embedded PGlite folder in the temp directory.
 * With JOBS_TEST_DATABASE_URL set (a PostgreSQL database on this PC): a fresh schema in that database,
 * reached through postgres-js exactly as the hub runs Jobs (DATABASE_URL + DATABASE_SCHEMA), and dropped
 * when the file is done. Only local servers are accepted, so the suite can never touch a shared database.
 */
export function setupTestDatabase(name: string) {
  const url = process.env.JOBS_TEST_DATABASE_URL;
  delete process.env.DATABASE_SCHEMA;
  if (!url) {
    process.env.PGLITE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), `jobs-${name}-`));
    delete process.env.DATABASE_URL;
    return;
  }
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) throw new Error("JOBS_TEST_DATABASE_URL must point at a database on this PC.");
  const schema = `jobs_test_${name}_${process.pid}_${Date.now().toString(36)}`.toLowerCase().replace(/[^a-z0-9_]/g, "_");
  process.env.DATABASE_URL = url;
  process.env.DATABASE_SCHEMA = schema;
  afterAll(async () => {
    const { closeDb } = await import("@/db");
    await closeDb();
    const postgres = (await import("postgres")).default;
    const sql = postgres(url, { max: 1, onnotice: () => {} });
    try {
      await sql.unsafe(`drop schema if exists "${schema}" cascade`);
    } finally {
      await sql.end({ timeout: 5 });
    }
  });
}
