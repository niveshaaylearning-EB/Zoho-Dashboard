import { spawn, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { Router, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import * as tar from "tar";
import { sql } from "drizzle-orm";
import { db } from "@crm/db";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { requireAuth } from "../middleware/auth.js";
import { env } from "../config/env.js";
import { EMAIL_TRACKER_DATA, emailTrackerHasData, startEmailTrackerEngine, stopEmailTrackerEngine } from "../lib/emailTrackerEngine.js";
import { DISTRIBUTOR_DATA, distributorHasData, startDistributorEngine, stopDistributorEngine } from "../lib/distributorEngine.js";

/**
 * One-time move of all data onto a new server, from the browser: the admin uploads the 4 files made
 * by scripts/export-data-for-server.mjs and this loads them — the main database, the Email tracker's
 * data and the Distributor's data — then starts both engines.
 *
 * Guarded three ways, because it replaces data: admin only (ADMIN_EMAIL); only while
 * DATA_IMPORT_ENABLED=true (set for go-live, removed after); and only while this server is still
 * empty — no clients, no communications, no users besides the admin, no engine data. Once an import
 * has run the server isn't empty any more, so it can never overwrite live data.
 */
export const dataImportRouter = Router();
dataImportRouter.use(requireAuth);
dataImportRouter.use((req: Request, _res: Response, next: NextFunction) => {
  if (req.user?.email !== env.ADMIN_EMAIL) throw new HttpError(403, "Only the admin can import data");
  next();
});

const FILES = {
  db: "niveshaay-db.sql.gz",
  emailTracker: "email-tracker-data.tar.gz",
  distributor: "distributor-data.tar.gz",
  sums: "SHA256SUMS.txt",
} as const;

let busy = false;

async function emptinessProblems(): Promise<string[]> {
  const problems: string[] = [];
  const count = async (table: string) =>
    Number((await db.execute(sql.raw(`select count(*)::int as n from ${table}`))).rows[0]?.n ?? 0);
  if ((await count("clients")) > 0) problems.push("this server already has clients");
  if ((await count("communication_jobs")) > 0) problems.push("this server already has communications");
  if ((await count("users")) > 1) problems.push("this server already has users besides the admin");
  if (emailTrackerHasData()) problems.push("the Email tracker already has data here");
  if (distributorHasData()) problems.push("the Distributor already has data here");
  return problems;
}

dataImportRouter.get(
  "/",
  asyncHandler(async (_req, res) => {
    const problems = env.DATA_IMPORT_ENABLED ? await emptinessProblems() : [];
    res.json({
      enabled: env.DATA_IMPORT_ENABLED,
      problems,
      available: env.DATA_IMPORT_ENABLED && problems.length === 0 && !busy,
      busy,
      files: Object.values(FILES),
    });
  }),
);

function findPsql(): string {
  if (env.PSQL_BIN) return env.PSQL_BIN;
  try {
    execFileSync("psql", ["--version"], { stdio: "ignore" });
    return "psql";
  } catch {}
  const base = "C:/Program Files/PostgreSQL";
  if (fs.existsSync(base)) {
    for (const v of fs.readdirSync(base).sort((a, b) => Number(b) - Number(a))) {
      const exe = path.join(base, v, "bin", "psql.exe");
      if (fs.existsSync(exe)) return exe;
    }
  }
  throw new HttpError(500, "psql (PostgreSQL's command-line client) isn't available on this server.");
}

function restoreDatabase(gzPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const psql = spawn(findPsql(), ["-X", "-q", "-v", "ON_ERROR_STOP=1", env.DATABASE_URL], { stdio: ["pipe", "ignore", "pipe"] });
    let stderr = "";
    psql.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    psql.on("error", reject);
    psql.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`Loading the database failed: ${stderr.slice(-800) || `exit ${code}`}`))));
    fs.createReadStream(gzPath).pipe(zlib.createGunzip()).pipe(psql.stdin);
  });
}

/** Lists an archive and refuses anything that could land outside its folder. */
async function checkArchive(file: string, mustContain: string[]): Promise<number> {
  const names: string[] = [];
  await tar.t({ file, onReadEntry: (e) => void names.push(e.path) });
  for (const n of names) {
    const clean = n.replace(/\\/g, "/");
    if (clean.startsWith("/") || /^[a-zA-Z]:/.test(clean) || clean.split("/").includes("..")) {
      throw new HttpError(400, `Unsafe file path inside ${path.basename(file)}: ${n}`);
    }
  }
  for (const m of mustContain) {
    if (!names.some((n) => n.replace(/^\.\//, "") === m || n.replace(/^\.\//, "").startsWith(`${m}/`))) {
      throw new HttpError(400, `${path.basename(file)} doesn't contain ${m} — is it the right file?`);
    }
  }
  return names.length;
}

const sha256 = (file: string) =>
  new Promise<string>((resolve, reject) => {
    const h = crypto.createHash("sha256");
    fs.createReadStream(file).on("data", (d) => h.update(d)).on("error", reject).on("end", () => resolve(h.digest("hex")));
  });

const uploadDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "niveshaay-import-"));

dataImportRouter.post(
  "/",
  (req: Request, res: Response, next: NextFunction) => {
    // Checked before accepting ~80 MB of upload, then again (atomically) inside.
    if (!env.DATA_IMPORT_ENABLED) return next(new HttpError(403, "Data import is switched off on this server (DATA_IMPORT_ENABLED)."));
    if (busy) return next(new HttpError(409, "An import is already running."));
    const dir = uploadDir();
    (req as Request & { importDir?: string }).importDir = dir;
    multer({
      storage: multer.diskStorage({ destination: dir, filename: (_r, f, cb) => cb(null, path.basename(f.originalname)) }),
      limits: { fileSize: 500 * 1024 * 1024, files: 4 },
    }).array("files", 4)(req, res, next);
  },
  asyncHandler(async (req, res) => {
    const dir = (req as Request & { importDir?: string }).importDir!;
    try {
      if (busy) throw new HttpError(409, "An import is already running.");
      busy = true;
      const problems = await emptinessProblems();
      if (problems.length) throw new HttpError(409, `Import refused — ${problems.join("; ")}.`);

      const got = new Set(((req.files as Express.Multer.File[]) ?? []).map((f) => f.originalname));
      const missing = Object.values(FILES).filter((f) => !got.has(f));
      if (missing.length) throw new HttpError(400, `Missing: ${missing.join(", ")}. Choose all 4 files from the migration folder.`);
      const p = (name: string) => path.join(dir, name);

      // 1. Nothing changed in transit.
      const sums = new Map(
        fs.readFileSync(p(FILES.sums), "utf8").split(/\r?\n/).filter(Boolean).map((l) => {
          const [hash, name] = l.trim().split(/\s+\*?/);
          return [name, hash] as const;
        }),
      );
      for (const name of [FILES.db, FILES.emailTracker, FILES.distributor]) {
        if (sums.get(name) !== (await sha256(p(name)))) throw new HttpError(400, `${name} doesn't match its checksum — it was damaged or changed. Export again.`);
      }

      // 2. Archives are safe and are the right ones.
      const etEntries = await checkArchive(p(FILES.emailTracker), ["tracker"]);
      const dEntries = await checkArchive(p(FILES.distributor), ["distributor.db"]);

      // 3. Engines off while their data arrives.
      await Promise.all([stopEmailTrackerEngine(), stopDistributorEngine()]);

      // 4. Main database (replaces the empty one; this also ends every session, the admin's too).
      await restoreDatabase(p(FILES.db));

      // 5. Engine data.
      fs.mkdirSync(EMAIL_TRACKER_DATA, { recursive: true });
      fs.mkdirSync(DISTRIBUTOR_DATA, { recursive: true });
      await tar.x({ file: p(FILES.emailTracker), cwd: EMAIL_TRACKER_DATA });
      await tar.x({ file: p(FILES.distributor), cwd: DISTRIBUTOR_DATA });

      // 6. Start the engines on their data.
      startEmailTrackerEngine();
      startDistributorEngine();

      const n = async (table: string) => Number((await db.execute(sql.raw(`select count(*)::int as n from ${table}`))).rows[0]?.n ?? 0);
      res.json({
        ok: true,
        imported: {
          users: await n("users"),
          clients: await n("clients"),
          communications: await n("communication_jobs"),
          emailTrackerFiles: etEntries,
          distributorFiles: dEntries,
        },
      });
    } finally {
      busy = false;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }),
);
