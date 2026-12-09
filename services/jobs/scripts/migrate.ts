/**
 * Apply database migrations without starting the app:   npm run db:migrate
 *
 * Uses DATABASE_URL (Postgres / Supabase) when set, otherwise the local PGlite database (PGLITE_DIR).
 * The app also migrates automatically on first database access unless AUTO_MIGRATE=false, so this is
 * mainly for production Postgres deployments that turn auto-migration off.
 *
 * PGlite is single-process: stop the app before running this against a local PGlite database.
 */
import fs from "node:fs";
import path from "node:path";
import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd());
const migrationsFolder = path.join(process.cwd(), "drizzle");

async function main() {
  const url = process.env.DATABASE_URL;
  if (url) {
    const postgres = (await import("postgres")).default;
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { postgresOptions, migratePostgres, dbSchema } = await import("../src/db/postgres-options");
    const { url: connectUrl, options } = postgresOptions(url);
    const client = postgres(connectUrl, { ...options, max: 1 });
    try {
      await migratePostgres(drizzle(client), client, migrationsFolder);
    } finally {
      await client.end();
    }
    console.log(`✓ Migrations applied (DATABASE_URL, schema ${dbSchema()}).`);
  } else {
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");
    const { migrate } = await import("drizzle-orm/pglite/migrator");
    const dir = process.env.PGLITE_DIR || path.join(process.cwd(), ".data", "pglite");
    fs.mkdirSync(dir, { recursive: true });
    const client = new PGlite(dir);
    try {
      await migrate(drizzle(client), { migrationsFolder });
    } finally {
      await client.close();
    }
    console.log(`✓ Migrations applied (local PGlite at ${dir}).`);
  }
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
