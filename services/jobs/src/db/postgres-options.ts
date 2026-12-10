import fs from "node:fs";
import path from "node:path";
import { readMigrationFiles } from "drizzle-orm/migrator";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { Sql } from "postgres";

/**
 * Settings for a regular PostgreSQL database (DATABASE_URL). Inside the hub, every section keeps its
 * data in one shared database, each in its own schema: this app's is DATABASE_SCHEMA ("hub_jobs");
 * unset means "public" (a database of its own). The hub also passes DATABASE_CA_FILE: the database
 * server's certificate is then checked against that list (verify-full), so nobody can pose as it.
 */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
// services/jobs -> repo root certs/ (the Next server and the scripts both run from services/jobs).
const REPO_CA_FILE = path.resolve(process.cwd(), "../../certs/aws-rds-global-bundle.pem");

export function dbSchema(): string {
  const s = process.env.DATABASE_SCHEMA || "public";
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(s)) throw new Error("DATABASE_SCHEMA must be a plain lower-case name (letters, digits, _)");
  return s;
}

export function postgresOptions(url: string) {
  const schema = dbSchema();
  const u = new URL(url);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  let ssl: false | { ca: string; rejectUnauthorized: true } | undefined;
  if (LOCAL_HOSTS.has(host)) ssl = false;
  else {
    // A remote database is always encrypted and its certificate checked (verify-full). Without
    // DATABASE_CA_FILE, use the repo's Amazon list when it is there; with neither, refuse rather than
    // fall back to an unencrypted or unchecked connection.
    const caFile = process.env.DATABASE_CA_FILE || (fs.existsSync(REPO_CA_FILE) ? REPO_CA_FILE : "");
    if (!caFile) throw new Error("DATABASE_CA_FILE is not set: a remote database needs the CA list its certificate is checked against.");
    for (const k of [...u.searchParams.keys()]) if (k.toLowerCase().startsWith("ssl")) u.searchParams.delete(k);
    ssl = { ca: fs.readFileSync(caFile, "utf8"), rejectUnauthorized: true };
  }
  return {
    url: u.toString(),
    options: {
      // prepare:false keeps us compatible with Supabase's transaction pooler (port 6543).
      prepare: false,
      max: Number(process.env.DATABASE_POOL_MAX ?? 5),
      // The database is shared with other apps and has few connections: give idle ones back after 5 min,
      // and don't wait forever for a connection to open.
      idle_timeout: 300,
      connect_timeout: 30,
      ...(ssl === undefined ? {} : { ssl }),
      // TimeZone UTC and ISO dates, as in the embedded PGlite database: the IST day math in lib/queries.ts
      // ("today", the per-day chart) adds +05:30 to a timestamptz and casts it to a date, which is only right
      // in UTC, and drizzle parses the timestamp text the server sends, which must be ISO.
      connection: { TimeZone: "UTC", DateStyle: "ISO, MDY", ...(schema === "public" ? {} : { search_path: schema }) },
      // postgres-js prints every server NOTICE with console.log by default (e.g. "schema ... already exists,
      // skipping" on each start). PGlite printed none: keep only warnings and worse.
      onnotice: (n: { severity?: string; message?: string }) => {
        if (n.severity && !["NOTICE", "INFO", "LOG", "DEBUG"].includes(n.severity)) console.warn(`[db] ${n.severity}: ${n.message}`);
      },
    },
  };
}

/**
 * Applies ./drizzle. With a schema set, the tables AND the migration history go into that schema: the
 * generated SQL names "public" explicitly, which is rewritten, and the history table (drizzle's default
 * is a shared "drizzle" schema) is kept in ours so it can't mix with another app's.
 */
export async function migratePostgres(db: PostgresJsDatabase<Record<string, unknown>>, client: Sql, migrationsFolder: string) {
  const schema = dbSchema();
  if (schema === "public") {
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    await migrate(db, { migrationsFolder });
    return;
  }
  await client.unsafe(`create schema if not exists "${schema}"`);
  const migrations = readMigrationFiles({ migrationsFolder });
  for (const m of migrations) m.sql = m.sql.map((s) => s.replaceAll('"public".', `"${schema}".`));
  const internals = db as unknown as {
    dialect: { migrate(ms: typeof migrations, session: unknown, config: object): Promise<void> };
    session: unknown;
  };
  await internals.dialect.migrate(migrations, internals.session, { migrationsFolder, migrationsSchema: schema });
}
