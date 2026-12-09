import "dotenv/config";
import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { DB_SCHEMA, db, pool } from "./client.js";

/**
 * Applies the migrations in ../migrations. With DATABASE_SCHEMA set (the shared database), the tables
 * and the migration history both go in that schema: the generated SQL names "public" explicitly, and
 * that is rewritten to the app's own schema, so nothing is ever created next to other apps' tables.
 */
async function main() {
  const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));
  if (DB_SCHEMA === "public") {
    await migrate(db, { migrationsFolder });
  } else {
    await pool.query(`CREATE SCHEMA IF NOT EXISTS "${DB_SCHEMA}"`);
    const migrations = readMigrationFiles({ migrationsFolder });
    for (const m of migrations) m.sql = m.sql.map((s) => s.replaceAll('"public".', `"${DB_SCHEMA}".`));
    // What drizzle's migrate() does, with the rewritten SQL and the history table in our schema.
    const internals = db as unknown as {
      dialect: { migrate(ms: typeof migrations, session: unknown, config: object): Promise<void> };
      session: unknown;
    };
    await internals.dialect.migrate(migrations, internals.session, { migrationsFolder, migrationsSchema: DB_SCHEMA });
  }
  console.log(`Migrations applied (schema ${DB_SCHEMA}).`);
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
