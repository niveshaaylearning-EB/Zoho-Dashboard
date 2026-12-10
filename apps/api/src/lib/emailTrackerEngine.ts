import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { db } from "@crm/db";
import { env } from "../config/env.js";
import { superviseEngine, type EngineHandle } from "./engineSupervisor.js";

/**
 * Runs the Email tracker's Python engine (services/email-tracker) alongside this API, so starting
 * the API starts the whole app. The engine listens on 127.0.0.1 only and requires a password only
 * this API knows (EMAIL_TRACKER_SECRET) — browsers reach it solely through /api/email-tracker,
 * after login and the Email tracker section check (routes/emailTracker.ts).
 *
 * All its data — the mailbox sign-in (encrypted with a key made from EMAIL_TRACKER_SECRET), the
 * sorter's progress, the collected email records and the dashboard's files — is in the shared
 * database (DATABASE_URL), schema hub_email_tracker. Nothing is kept on this machine's disk.
 */
const ENGINE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../services/email-tracker");

let handle: EngineHandle | null = null;
let waiting: NodeJS.Timeout | null = null;
const log = (msg: string) => console.log(`[email-tracker] ${msg}`);

/**
 * As before the move to the database, the engine only starts once its store has data (the mailbox
 * sign-in or the email history), so the sorter can't begin on an empty state and re-sort emails a
 * not-yet-copied history had already handled. Until then the Email tracker answers "starting up or
 * unavailable", exactly as it did while waiting for its data. EMAIL_TRACKER_ENV_START_FRESH=1 skips this.
 */
async function emailTrackerHasData(): Promise<boolean> {
  if (process.env.EMAIL_TRACKER_ENV_START_FRESH === "1") return true;
  try {
    const r = await db.execute(sql`select exists(select 1 from hub_email_tracker.files where path in
      ('signin_cache.bin', 'tracker/emails_master.jsonl')) as has`);
    const row = (Array.isArray(r) ? r[0] : (r as { rows?: unknown[] }).rows?.[0]) as { has?: boolean } | undefined;
    return row?.has === true;
  } catch (err) {
    // No table yet (a database the engine has never used) counts as no data.
    if ((err as { code?: string }).code === "42P01" || (err as { cause?: { code?: string } }).cause?.code === "42P01") return false;
    throw err;
  }
}

export function startEmailTrackerEngine() {
  if (handle || waiting) return;
  if (!env.EMAIL_TRACKER_ENABLED) return log("disabled (EMAIL_TRACKER_ENABLED=false)");
  if (!env.EMAIL_TRACKER_SECRET || !env.INTERNAL_SECRET) {
    return log("not started: EMAIL_TRACKER_SECRET and INTERNAL_SECRET must be set in apps/api/.env");
  }
  const check = () => {
    emailTrackerHasData()
      .then((has) => {
        if (has) {
          if (waiting) clearInterval(waiting);
          waiting = null;
          launch();
        } else if (!waiting) {
          log("waiting for its data (none in database schema hub_email_tracker yet) — run python import_files_to_db.py --hub in services/email-tracker");
          waiting = setInterval(check, 60_000);
          waiting.unref();
        }
      })
      .catch((err) => {
        log(`couldn't check its data (${err instanceof Error ? err.message : String(err)}) — trying again in a minute`);
        if (!waiting) {
          waiting = setInterval(check, 60_000);
          waiting.unref();
        }
      });
  };
  check();
}

function launch() {
  if (handle) return;
  log(`starting engine on 127.0.0.1:${env.EMAIL_TRACKER_PORT} (mailbox sorter ${env.EMAIL_TRACKER_SORTER_ENABLED ? "ON" : "off"})`);
  handle = superviseEngine({
    name: "email-tracker",
    command: env.PYTHON_BIN,
    args: ["-u", "main.py"],
    cwd: ENGINE_DIR,
    envPrefix: "EMAIL_TRACKER_ENV_",
    env: {
      PORT: String(env.EMAIL_TRACKER_PORT),
      BIND_HOST: "127.0.0.1",
      DASHBOARD_PASSWORD: env.EMAIL_TRACKER_SECRET,
      DASHBOARD_USER: "niveshaay-app",
      FRAME_ANCESTORS: env.WEB_ORIGIN,
      MAIN_APP_URL: `http://127.0.0.1:${env.PORT}`,
      INTERNAL_SECRET: env.INTERNAL_SECRET,
      ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY,
      SORTER_ENABLED: env.EMAIL_TRACKER_SORTER_ENABLED ? "1" : "0",
      DATABASE_URL: env.DATABASE_URL,
      DATABASE_SCHEMA: "hub_email_tracker",
      DATABASE_CA_FILE: env.DATABASE_CA_FILE,
      // The database server is shared (80 connections in all).
      DATABASE_POOL_SIZE: "2",
    },
  });
}

export async function stopEmailTrackerEngine() {
  if (waiting) clearInterval(waiting);
  waiting = null;
  const h = handle;
  handle = null;
  await h?.stop();
}
