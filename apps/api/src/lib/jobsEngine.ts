import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { env } from "../config/env.js";
import { JOBS_OWNER_EMAIL } from "../config/jobsOwner.js";
import { superviseEngine, type EngineHandle } from "./engineSupervisor.js";

/**
 * Runs the Jobs section (services/jobs, a Next.js app built with basePath /jobs-app) alongside this
 * API, on 127.0.0.1 only, in trusted-proxy mode: it answers only requests carrying JOBS_SECRET AND
 * the owner's e-mail (JOBS_OWNER_EMAIL), i.e. ones routes/jobs.ts forwards after login + the owner
 * check. Its own password login is switched off.
 *
 * Build it once before starting the API: `npm run build` in services/jobs.
 *
 * Its data is an embedded database folder (PGLITE_DIR): locally services/jobs/.env.local, on the
 * server JOBS_ENV_PGLITE_DIR on the /data volume. Only one process may open that folder, so the
 * old stand-alone copy of the app must not run at the same time.
 */
export const JOBS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../services/jobs");
let handle: EngineHandle | null = null;

export function startJobsEngine() {
  const log = (msg: string) => console.log(`[jobs] ${msg}`);
  if (handle) return;
  if (!env.JOBS_ENABLED) return log("disabled (JOBS_ENABLED=false)");
  if (env.JOBS_SECRET.length < 32) return log("not started: JOBS_SECRET (32+ characters) must be set in apps/api/.env");
  const nextBin = path.join(JOBS_ROOT, "node_modules", "next", "dist", "bin", "next");
  if (!fs.existsSync(nextBin)) return log("not started: run `npm ci` in services/jobs");
  if (!fs.existsSync(path.join(JOBS_ROOT, ".next", "BUILD_ID"))) return log("not started: not built yet — run `npm run build` in services/jobs");

  log(`starting on 127.0.0.1:${env.JOBS_PORT}`);
  handle = superviseEngine({
    name: "jobs",
    command: process.execPath,
    args: [nextBin, "start", "-H", "127.0.0.1", "-p", String(env.JOBS_PORT)],
    cwd: JOBS_ROOT,
    envPrefix: "JOBS_ENV_",
    env: {
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      TRUSTED_PROXY_SECRET: env.JOBS_SECRET,
      TRUSTED_OWNER_EMAIL: JOBS_OWNER_EMAIL,
      // The page that frames it: the only origin whose theme messages it accepts.
      HUB_WEB_ORIGIN: env.WEB_ORIGIN,
      // Links in its alerts open the Jobs page of this app.
      APP_URL: `${env.WEB_ORIGIN}/jobs`,
    },
  });
}

export async function stopJobsEngine() {
  const h = handle;
  handle = null;
  await h?.stop();
}
