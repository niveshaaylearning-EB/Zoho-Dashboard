import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { env } from "../config/env.js";
import { superviseEngine, type EngineHandle } from "./engineSupervisor.js";

/**
 * Runs the CRM section's FastAPI server (services/crm/backend) alongside this API, on 127.0.0.1
 * only, in trusted-proxy mode: it accepts only requests carrying CRM_SECRET, i.e. ones this API
 * forwards after login + the CRM section check (routes/crm.ts); its own OTP login is switched off.
 * Its screens (services/crm/frontend, a Vite build — `npm run build` there) are static files that
 * routes/crm.ts serves itself, so there is no second process for them.
 *
 * Its data is in the shared database (DATABASE_URL), schema dash_data.
 */
export const CRM_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../services/crm");
export const CRM_DIST = path.join(CRM_ROOT, "frontend", "dist");
let handle: EngineHandle | null = null;

export function startCrmEngine() {
  const log = (msg: string) => console.log(`[crm] ${msg}`);
  if (handle) return;
  if (!env.CRM_ENABLED) return log("disabled (CRM_ENABLED=false)");
  if (!env.CRM_SECRET) return log("not started: CRM_SECRET must be set in apps/api/.env");
  const python = path.join(CRM_ROOT, "backend", ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  if (!fs.existsSync(python)) return log(`not started: no Python environment at ${python}`);
  if (!fs.existsSync(path.join(CRM_DIST, "index.html"))) log("screens not built yet — run `npm run build` in services/crm/frontend");

  log(`starting server on 127.0.0.1:${env.CRM_API_PORT}`);
  handle = superviseEngine({
    name: "crm-api",
    command: python,
    // One worker: the reminder scheduler and the WhatsApp intake poller run as threads in this
    // process, and the sign-in rate limits are in memory.
    args: ["-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", String(env.CRM_API_PORT), "--workers", "1"],
    cwd: path.join(CRM_ROOT, "backend"),
    envPrefix: "CRM_ENV_",
    env: {
      TRUSTED_PROXY_SECRET: env.CRM_SECRET,
      // Same-origin behind this API: no browser talks to the engine directly.
      ALLOWED_ORIGINS: "",
      DATABASE_URL: env.DATABASE_URL,
      DATABASE_CA_FILE: env.DATABASE_CA_FILE,
      // Where this API keeps the subscriber file uploaded in Communication (clients / client_portfolios):
      // the CRM reads it, read-only, to check that confirmed leads really subscribed.
      HUB_SCHEMA: env.DATABASE_SCHEMA,
      // The database server is shared (80 connections in all): 4 kept open, 4 more at a peak.
      DATABASE_POOL_SIZE: "4",
    },
  });
}

export async function stopCrmEngine() {
  const h = handle;
  handle = null;
  await h?.stop();
}
