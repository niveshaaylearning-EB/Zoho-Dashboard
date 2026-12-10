import "server-only";
import path from "node:path";
import fs from "node:fs";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "./schema";
import { ensureDefaults } from "./defaults";

export type DB = PostgresJsDatabase<typeof schema>;

type Holder = { db?: DB; init?: Promise<DB>; driver?: "postgres" | "pglite"; close?: () => Promise<void> };
const g = globalThis as unknown as { __jobsDb?: Holder };
const holder: Holder = (g.__jobsDb ??= {});

const migrationsFolder = path.join(process.cwd(), "drizzle");

async function init(): Promise<DB> {
  const url = process.env.DATABASE_URL;
  let db: DB;
  if (url) {
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const postgres = (await import("postgres")).default;
    const { postgresOptions, migratePostgres } = await import("./postgres-options");
    // Schema, TLS check and pool size: see postgres-options.ts.
    const { url: connectUrl, options } = postgresOptions(url);
    const client = postgres(connectUrl, options);
    db = drizzle(client, { schema });
    holder.driver = "postgres";
    try {
      if (process.env.AUTO_MIGRATE !== "false") {
        await migratePostgres(db as unknown as Parameters<typeof migratePostgres>[0], client, migrationsFolder);
      }
      await ensureDefaults(db);
    } catch (err) {
      // The next request starts over with a new pool: close this one so a failed start doesn't keep
      // connections to the shared database open.
      await client.end({ timeout: 5 }).catch(() => {});
      throw err;
    }
    holder.db = db;
    holder.close = () => client.end({ timeout: 5 });
    return db;
  } else {
    if (process.env.VERCEL) {
      throw new Error("DATABASE_URL is not set. On Vercel the embedded database cannot persist; set DATABASE_URL to a Postgres database (e.g. Supabase) in the project's environment variables.");
    }
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");
    const dir = process.env.PGLITE_DIR || path.join(process.cwd(), ".data", "pglite");
    fs.mkdirSync(dir, { recursive: true });
    const client = new PGlite(dir);
    const pdb = drizzle(client, { schema });
    const { migrate } = await import("drizzle-orm/pglite/migrator");
    await migrate(pdb, { migrationsFolder });
    db = pdb as unknown as DB;
    holder.driver = "pglite";
    holder.close = () => client.close();
  }
  await ensureDefaults(db);
  holder.db = db;
  return db;
}

export async function getDb(): Promise<DB> {
  if (holder.db) return holder.db;
  if (!holder.init) {
    holder.init = init().catch((err) => {
      holder.init = undefined;
      throw err;
    });
  }
  return holder.init;
}

/** Close the connection (tests use it before dropping their throwaway schema). */
export async function closeDb() {
  const close = holder.close;
  holder.db = holder.init = holder.close = undefined;
  await close?.();
}

export function dbDriver() {
  return holder.driver ?? (process.env.DATABASE_URL ? "postgres" : "pglite");
}

export { schema };
