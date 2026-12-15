import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { env } from "../config/env.js";
import { superviseEngine, type EngineHandle } from "./engineSupervisor.js";

/**
 * Runs the Distributor section's two processes alongside this API, both on 127.0.0.1 only:
 *  - its FastAPI server (services/distributor/backend), in trusted-proxy mode: it accepts only
 *    requests carrying DISTRIBUTOR_SECRET, i.e. ones this API forwards after login + the
 *    Distributor section check (routes/distributor.ts); its own login is switched off.
 *  - its screens (services/distributor/frontend), a Next.js build made for embedding — build it
 *    with `npm run build:embedded` in that folder after changing its code.
 * All its data — every table and every stored file (uploads, exports, attachments) — is in the
 * shared database (DATABASE_URL), schema hub_distributor. Nothing is kept on this machine's disk.
 * (Its old SQLite database and files in services/distributor/data were copied in once, with
 * backend/scripts/copy_sqlite_to_postgres.py, and are not used any more.)
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../services/distributor");
let handles: EngineHandle[] = [];

function findServerJs(dir: string): string | null {
  if (!fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name === "server.js") return full;
    if (entry.isDirectory()) {
      const found = findServerJs(full);
      if (found) return found;
    }
  }
  return null;
}

export function startDistributorEngine() {
  const log = (msg: string) => console.log(`[distributor] ${msg}`);
  if (handles.length) return;
  if (!env.DISTRIBUTOR_ENABLED) return log("disabled (DISTRIBUTOR_ENABLED=false)");
  if (!env.DISTRIBUTOR_SECRET || !env.INTERNAL_SECRET) {
    return log("not started: DISTRIBUTOR_SECRET and INTERNAL_SECRET must be set in apps/api/.env");
  }
  const python = path.join(ROOT, "backend", ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  if (!fs.existsSync(python)) return log(`not started: no Python environment at ${python}`);
  const serverJs = findServerJs(path.join(ROOT, "frontend", ".next", "standalone"));
  if (!serverJs) return log("screens not built yet — run `npm run build:embedded` in services/distributor/frontend");

  log(`starting server on 127.0.0.1:${env.DISTRIBUTOR_API_PORT} and screens on 127.0.0.1:${env.DISTRIBUTOR_WEB_PORT}`);
  const api = superviseEngine({
    name: "distributor-api",
    command: python,
    // One worker: the engine runs its job runner and scheduler as threads inside this process.
    args: ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(env.DISTRIBUTOR_API_PORT), "--workers", "1"],
    cwd: path.join(ROOT, "backend"),
    envPrefix: "DISTRIBUTOR_ENV_",
    env: {
      TRUSTED_PROXY_SECRET: env.DISTRIBUTOR_SECRET,
      DATABASE_URL: env.DATABASE_URL,
      DATABASE_SCHEMA: "hub_distributor",
      DATABASE_CA_FILE: env.DATABASE_CA_FILE,
      // The database server is shared (80 connections in all): 3 kept open, 2 more at a peak.
      DATABASE_POOL_SIZE: "3",
      MAIN_APP_URL: `http://127.0.0.1:${env.PORT}`,
      INTERNAL_SECRET: env.INTERNAL_SECRET,
      // The shared key, so Distributor Claude use is billed and capped with everything else.
      ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY,
      // "Email distributor" sends from the sender's own Microsoft 365 mailbox through the company's
      // Microsoft app, the Email tracker's (IDs only; no secret). DISTRIBUTOR_ENV_MS_* can set others.
      ...microsoftApp(),
    },
  });
  const web = superviseEngine({
    name: "distributor-web",
    command: process.execPath,
    args: [serverJs],
    cwd: path.dirname(serverJs),
    env: { PORT: String(env.DISTRIBUTOR_WEB_PORT), HOSTNAME: "127.0.0.1", NODE_ENV: "production" },
  });
  handles = [api, web];
}

export async function stopDistributorEngine() {
  const hs = handles;
  handles = [];
  await Promise.all(hs.map((h) => h.stop()));
}

/** The company's Microsoft app (tenant and app IDs, not secrets) for the Distributor's sending mailbox. */
function microsoftApp(): Record<string, string> {
  const tenant = process.env.DISTRIBUTOR_ENV_MS_TENANT_ID || process.env.EMAIL_TRACKER_ENV_TENANT_ID;
  const client = process.env.DISTRIBUTOR_ENV_MS_CLIENT_ID || process.env.EMAIL_TRACKER_ENV_CLIENT_ID;
  return tenant && client ? { MS_TENANT_ID: tenant, MS_CLIENT_ID: client } : {};
}
