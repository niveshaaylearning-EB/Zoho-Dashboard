import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { env } from "../config/env.js";
import { superviseEngine, type EngineHandle } from "./engineSupervisor.js";

/**
 * Runs the Business analysis section's FastAPI server (services/business/backend) alongside this API,
 * on 127.0.0.1 only, in trusted-proxy mode: it accepts only requests carrying BUSINESS_SECRET, i.e.
 * ones this API forwards after login + the BUSINESS_ANALYSIS section check (routes/business.ts); it
 * has no login of its own. Its screens (services/business/frontend, a Vite build — `npm run build`
 * there) are static files that routes/business.ts serves itself, so there is no second process.
 *
 * Its data is in the shared database (DATABASE_URL), schema nia_analyser — the same tables the
 * standalone Equity Business Dashboard (Analyser) app uses, so both show the same data and an upload
 * in either appears in both.
 */
export const BUSINESS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../services/business");
export const BUSINESS_DIST = path.join(BUSINESS_ROOT, "frontend", "dist");
let handle: EngineHandle | null = null;

export function startBusinessEngine() {
  const log = (msg: string) => console.log(`[business] ${msg}`);
  if (handle) return;
  if (!env.BUSINESS_ENABLED) return log("disabled (BUSINESS_ENABLED=false)");
  const python = path.join(BUSINESS_ROOT, "backend", ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  if (!fs.existsSync(python)) return log(`not started: no Python environment at ${python}`);
  if (!fs.existsSync(path.join(BUSINESS_DIST, "index.html"))) log("screens not built yet — run `npm run build` in services/business/frontend");

  log(`starting server on 127.0.0.1:${env.BUSINESS_API_PORT}`);
  handle = superviseEngine({
    name: "business-api",
    command: python,
    // One worker: the dataset cache (the compressed subscriber export) is held in this process's
    // memory and shared by every visitor; a second worker would hold a second copy.
    args: ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(env.BUSINESS_API_PORT), "--workers", "1"],
    cwd: path.join(BUSINESS_ROOT, "backend"),
    envPrefix: "BUSINESS_ENV_",
    env: {
      TRUSTED_PROXY_SECRET: env.BUSINESS_SECRET,
      DATABASE_URL: env.DATABASE_URL,
      DATABASE_CA_FILE: env.DATABASE_CA_FILE,
      ANALYSER_SCHEMA: "nia_analyser",
      // The database server is shared (80 connections in all): a small pool is plenty here.
      DATABASE_POOL_SIZE: "3",
    },
  });
}

export async function stopBusinessEngine() {
  const h = handle;
  handle = null;
  await h?.stop();
}
