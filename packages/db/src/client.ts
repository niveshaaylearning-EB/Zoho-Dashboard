import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "./schema.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is not set");
}

/**
 * Every section keeps its data in one shared PostgreSQL database, each in its own schema; this app's
 * tables are in DATABASE_SCHEMA, default "hub". Every connection is pinned to that one schema, with
 * no fallback to "public" — in the shared database that's where other applications' tables live.
 * ("public" only if set explicitly, for an old single-app development database.)
 */
export const DB_SCHEMA = process.env.DATABASE_SCHEMA || "hub";
const DB_TIMEZONE = process.env.DATABASE_TIMEZONE || "Asia/Kolkata";
if (!/^[A-Za-z0-9_+\-\/]{1,64}$/.test(DB_TIMEZONE)) throw new Error("DATABASE_TIMEZONE must be a time zone name such as Asia/Kolkata");
if (!/^[a-z_][a-z0-9_]{0,62}$/.test(DB_SCHEMA)) {
  throw new Error("DATABASE_SCHEMA must be a plain lower-case name (letters, digits, _)");
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
const DEFAULT_CA_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../certs/aws-rds-global-bundle.pem");

/**
 * TLS for a database that isn't on this machine: always encrypted AND the server's certificate is
 * checked against the CA list in DATABASE_CA_FILE (default certs/aws-rds-global-bundle.pem, Amazon's
 * public list), so nobody in between can pose as the database. Any sslmode in the URL is ignored.
 */
export function databaseConnection(url: string): { connectionString: string; ssl?: { ca: string; rejectUnauthorized: true } } {
  const u = new URL(url);
  for (const k of [...u.searchParams.keys()]) if (k.toLowerCase().startsWith("ssl")) u.searchParams.delete(k);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (LOCAL_HOSTS.has(host)) return { connectionString: u.toString() };
  const caFile = process.env.DATABASE_CA_FILE || DEFAULT_CA_FILE;
  return { connectionString: u.toString(), ssl: { ca: fs.readFileSync(caFile, "utf8"), rejectUnauthorized: true } };
}

export const pool = new Pool({
  ...databaseConnection(connectionString),
  // The database server is shared with other company apps (80 connections in all): keep this small.
  max: Number(process.env.DATABASE_POOL_SIZE || 5),
  // Session time zone: the hub's data was written on this PC's database (India time) and "today" / "this
  // month" in SQL (now(), date_trunc) should keep meaning India time on a server that runs in UTC.
  options: [DB_SCHEMA === "public" ? "" : `-c search_path=${DB_SCHEMA}`, `-c TimeZone=${DB_TIMEZONE}`].filter(Boolean).join(" "),
  connectionTimeoutMillis: 15_000,
  idleTimeoutMillis: 30_000,
  keepAlive: true,
});
// An idle connection the server drops (a restart, maintenance, a network reset) is reported here. Without a
// listener Node treats it as an unhandled error and the whole API exits; with one, the pool just discards
// that connection and opens a fresh one for the next query.
pool.on("error", (err) => console.error(`[db] idle database connection lost: ${err.message}`));
export const db = drizzle(pool, { schema });
export type Database = typeof db;
