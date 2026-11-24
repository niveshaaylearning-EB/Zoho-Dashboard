import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { env } from "../config/env.js";
import { superviseEngine, type EngineHandle } from "./engineSupervisor.js";

/**
 * Runs the Email tracker's Python engine (services/email-tracker) alongside this API, so starting
 * the API starts the whole app. The engine listens on 127.0.0.1 only and requires a password only
 * this API knows (EMAIL_TRACKER_SECRET) — browsers reach it solely through /api/email-tracker,
 * after login and the Email tracker section check (routes/emailTracker.ts).
 *
 * It only starts once its data folder has data (mailbox sign-in or email history): on a fresh
 * server it waits for the data import (routes/dataImport.ts), so the sorter can't begin on an empty
 * state and then re-sort emails the imported history had already handled.
 */
const ENGINE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../services/email-tracker");
export const EMAIL_TRACKER_DATA = env.EMAIL_TRACKER_DATA_DIR || path.join(ENGINE_DIR, "data");

let handle: EngineHandle | null = null;
const log = (msg: string) => console.log(`[email-tracker] ${msg}`);

export function emailTrackerHasData(): boolean {
  return (
    fs.existsSync(path.join(EMAIL_TRACKER_DATA, "signin_cache.bin")) ||
    fs.existsSync(path.join(EMAIL_TRACKER_DATA, "tracker", "emails_master.jsonl"))
  );
}

export function startEmailTrackerEngine() {
  if (handle) return;
  if (!env.EMAIL_TRACKER_ENABLED) return log("disabled (EMAIL_TRACKER_ENABLED=false)");
  if (!env.EMAIL_TRACKER_SECRET || !env.INTERNAL_SECRET) {
    return log("not started: EMAIL_TRACKER_SECRET and INTERNAL_SECRET must be set in apps/api/.env");
  }
  if (!emailTrackerHasData()) return log(`waiting for its data (none in ${EMAIL_TRACKER_DATA} yet) — use Import data`);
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
      // Sign-in cache, sorter progress, and the tracker's record/dashboard files (DATA_DIR/tracker).
      DATA_DIR: EMAIL_TRACKER_DATA,
    },
  });
}

export async function stopEmailTrackerEngine() {
  const h = handle;
  handle = null;
  await h?.stop();
}
