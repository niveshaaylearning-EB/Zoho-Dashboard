import "server-only";
import path from "node:path";
import fs from "node:fs";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "./schema";
import { ensureDefaults } from "./defaults";

export type DB = PostgresJsDatabase<typeof schema>;

type Holder = { db?: DB; init?: Promise<DB>; driver?: "postgres" | "pglite" };
const g = globalThis as unknown as { __jobsDb?: Holder };
const holder: Holder = (g.__jobsDb ??= {});

const migrationsFolder = path.join(process.cwd(), "drizzle");

async function init(): Promise<DB> {
  const url = process.env.DATABASE_URL;
  let db: DB;
  if (url) {
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const postgres = (await import("postgres")).default;
    // prepare:false keeps us compatible with Supabase's transaction pooler (port 6543).
    const client = postgres(url, { prepare: false, max: Number(process.env.DATABASE_POOL_MAX ?? 5) });
    db = drizzle(client, { schema });
    holder.driver = "postgres";
    if (process.env.AUTO_MIGRATE !== "false") {
      const { migrate } = await import("drizzle-orm/postgres-js/migrator");
      await migrate(db, { migrationsFolder });
    }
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

export function dbDriver() {
  return holder.driver ?? (process.env.DATABASE_URL ? "postgres" : "pglite");
}

export { schema };
