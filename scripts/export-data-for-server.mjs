// Packs all of this PC's live data into one folder to move to the server at go-live:
//   migration/niveshaay-db.sql.gz          main database (users, communications, clients, AI budget)
//   migration/email-tracker-data.tar.gz    Email tracker: mailbox sign-in, sorter progress, history
//   migration/distributor-data.tar.gz      Distributor: its database (consistent copy) + files
//   migration/SHA256SUMS.txt               checksums, to confirm nothing changed in transit
//
// Run from the repo root, with the app STOPPED (so nothing changes mid-copy):
//   node scripts/export-data-for-server.mjs
// (--allow-running skips that check — for a test run only.)
//
// The folder holds client data: copy it straight to the server (WinSCP/scp), never by email or
// chat, and delete it from this PC once the server is confirmed working. See DEPLOYMENT.md step 5.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import zlib from "node:zlib";

const OUT = "migration";
const allowRunning = process.argv.includes("--allow-running");

function readEnvValue(file, key) {
  const line = fs.readFileSync(file, "utf8").split(/\r?\n/).find((l) => l.startsWith(`${key}=`));
  return line ? line.slice(key.length + 1).trim().replace(/^"|"$/g, "") : "";
}

function portInUse(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: "127.0.0.1", port }, () => (s.destroy(), resolve(true)));
    s.on("error", () => resolve(false));
  });
}

function findPgDump() {
  try {
    execFileSync("pg_dump", ["--version"], { stdio: "ignore" });
    return "pg_dump";
  } catch {}
  const base = "C:/Program Files/PostgreSQL";
  if (fs.existsSync(base)) {
    for (const v of fs.readdirSync(base).sort((a, b) => Number(b) - Number(a))) {
      const exe = path.join(base, v, "bin", "pg_dump.exe");
      if (fs.existsSync(exe)) return exe;
    }
  }
  throw new Error("pg_dump not found — install PostgreSQL's command-line tools.");
}

const sha256 = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const mb = (file) => `${(fs.statSync(file).size / 1048576).toFixed(1)} MB`;

// 1. Nothing may be running, or the copies could be mid-change.
if (!allowRunning) {
  for (const [port, what] of [[4000, "the API"], [4100, "the Email tracker"], [8100, "the Distributor"]]) {
    if (await portInUse(port)) {
      console.error(`Stop the app first (${what} is running on port ${port}), then run this again.`);
      process.exit(1);
    }
  }
}
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT);

// 2. Main database: plain SQL (loads into any recent Postgres), recreating tables on restore.
const dbUrl = readEnvValue("apps/api/.env", "DATABASE_URL");
const sqlPath = path.join(OUT, "niveshaay-db.sql");
execFileSync(findPgDump(), ["--no-owner", "--no-acl", "--clean", "--if-exists", "-f", sqlPath, dbUrl], { stdio: ["ignore", "inherit", "inherit"] });
fs.writeFileSync(`${sqlPath}.gz`, zlib.gzipSync(fs.readFileSync(sqlPath), { level: 9 }));
fs.rmSync(sqlPath);
console.log(`main database        -> ${sqlPath}.gz (${mb(`${sqlPath}.gz`)})`);

// 3. Email tracker data folder as-is.
execFileSync("tar", ["-czf", path.join(OUT, "email-tracker-data.tar.gz"), "-C", "services/email-tracker/data", "."]);
console.log(`Email tracker data   -> ${OUT}/email-tracker-data.tar.gz (${mb(path.join(OUT, "email-tracker-data.tar.gz"))})`);

// 4. Distributor: a consistent SQLite copy (its own backup method) plus its files.
// Staged inside OUT (same drive) so the archive can be named by a relative path — see below.
const stage = path.join(OUT, "_distributor");
fs.mkdirSync(stage);
try {
  const python = path.resolve("services/distributor/backend/.venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  execFileSync(python, ["-c", [
    "import sqlite3, sys",
    "src = sqlite3.connect('file:' + sys.argv[1] + '?mode=ro', uri=True); dst = sqlite3.connect(sys.argv[2])",
    "src.backup(dst); assert dst.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'; dst.close(); src.close()",
  ].join("\n"), path.resolve("services/distributor/data/distributor.db"), path.join(stage, "distributor.db")]);
  fs.cpSync("services/distributor/data/storage", path.join(stage, "storage"), { recursive: true });
  // Relative archive path on purpose: GNU tar reads "d:\…" as a remote host name.
  execFileSync("tar", ["-czf", "../distributor-data.tar.gz", "."], { cwd: stage });
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
console.log(`Distributor data     -> ${OUT}/distributor-data.tar.gz (${mb(path.join(OUT, "distributor-data.tar.gz"))})`);

// 5. Checksums.
const files = ["niveshaay-db.sql.gz", "email-tracker-data.tar.gz", "distributor-data.tar.gz"];
fs.writeFileSync(path.join(OUT, "SHA256SUMS.txt"), files.map((f) => `${sha256(path.join(OUT, f))}  ${f}`).join("\n") + "\n");
console.log(`\nReady in ./${OUT}. It contains client data: copy it straight to the server, then delete it here.`);
