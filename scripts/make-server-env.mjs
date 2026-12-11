// Builds the API service's environment for the hosted server (Easypanel) from this PC's settings:
//   apps/api/.env                      -> as-is, except the address/production values below
//   services/email-tracker/.env        -> EMAIL_TRACKER_ENV_<NAME>  (only that engine sees them)
//   services/distributor/backend/.env  -> DISTRIBUTOR_ENV_<NAME>    (only that engine sees them)
//   services/crm/backend/.env          -> CRM_ENV_<NAME>            (only that engine sees them)
//   services/jobs/.env.local           -> JOBS_ENV_<NAME>           (only that engine sees them)
//
// The database is the shared PostgreSQL in apps/api/.env (DATABASE_URL): the server uses the same one,
// so all the data is already where the server needs it. Each engine gets it, with its own schema, from
// the API itself (lib/*Engine.ts), never from its own settings.
//
// Usage (from the repository root):
//   node scripts/make-server-env.mjs --web https://<the app's address>
// The single service (root Dockerfile) serves the website, the API and the email content on that one
// address. --api / --content give them separate addresses instead (two-service setup only).
//
// Writes deploy/server.env (git-ignored). It contains every secret: paste it into the API service's
// Environment in Easypanel, then delete the file. Nothing is printed except the setting names.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
if (!args.web) {
  console.error("Missing --web. See the usage at the top of this file.");
  process.exit(1);
}
args.api ??= args.web;
args.content ??= args.web;

function readEnv(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_][A-Z0-9_]*=/.test(l))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^(["'])(.*)\1$/, "$2")]);
}
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

const api = readEnv("apps/api/.env");
const apiValue = (k) => api.find(([n]) => n === k)?.[1] ?? "";

// The server must use the shared database, not a database on this PC.
let dbHost = "";
try {
  dbHost = new URL(apiValue("DATABASE_URL")).hostname;
} catch {
  fail("apps/api/.env has no valid DATABASE_URL.");
}
if (["localhost", "127.0.0.1", "::1", "[::1]", ""].includes(dbHost)) {
  fail("apps/api/.env's DATABASE_URL points at this PC: set it to the shared database first.");
}
// The sign-in tokens' key must be a real secret, not the public example value.
const jwt = apiValue("JWT_SECRET");
if (jwt.length < 32 || /change|replace|example|secret/i.test(jwt)) {
  fail("apps/api/.env's JWT_SECRET is missing, short or a placeholder: set 32+ random characters first.");
}

// Local-only settings that must not go to the server, and values the server sets itself.
const DROP = new Set([
  "PORT", "CONTENT_PORT", "ZOHO_BROWSER_CDP_URL", "WEB_ORIGIN", "NEXT_PUBLIC_API_URL", "PUBLIC_BASE_URL",
  // Set below to the server's own values (one line each, so there is never a second, conflicting one).
  "AUTO_TUNNEL", "TEMPLATE_SYNC_INTERVAL_MINUTES",
  // The image sets these (its own paths).
  "DATABASE_CA_FILE", "PYTHON_BIN",
  // Retired with the move to the shared database.
  "EMAIL_TRACKER_DATA_DIR", "DISTRIBUTOR_DATA_DIR", "DATA_IMPORT_ENABLED",
]);
const out = [];
for (const [k, v] of api) if (!DROP.has(k)) out.push([k, v]);
out.push(
  ["WEB_ORIGIN", args.web.replace(/\/$/, "")],
  // The API's address, baked into the website when the single service (root Dockerfile) is built.
  ["NEXT_PUBLIC_API_URL", args.api.replace(/\/$/, "")],
  // The public email-content links Zoho fetches (the content app, port 4001).
  ["PUBLIC_BASE_URL", args.content.replace(/\/$/, "")],
  ["AUTO_TUNNEL", "false"],
  ["TEMPLATE_SYNC_INTERVAL_MINUTES", "0"],
);

// Engines: their database and data locations come from the API, so those are never copied.
const ENGINE_DB = ["DATABASE_URL", "DATABASE_SCHEMA", "DATABASE_CA_FILE", "DATABASE_POOL_SIZE", "DATABASE_POOL_MAX",
  "DB_NAME", "DB_USER", "DB_PASS", "DB_HOST", "DB_DIALECT", "DATA_DIR", "TRACKER_DATA", "STORAGE_DIR", "PGLITE_DIR"];

// Blank engine settings are left out: every engine treats a blank value exactly like a missing one.
for (const [k, v] of readEnv("services/email-tracker/.env")) if (!ENGINE_DB.includes(k) && v !== "") out.push([`EMAIL_TRACKER_ENV_${k}`, v]);

// The Distributor's own login is off behind the app; these are its working keys only. Its SECRET_KEY
// signs its links and codes: kept if this PC has a real one, otherwise a new random one.
const DIST_DROP = new Set(["BOOTSTRAP_ADMIN_PASSWORD", "CORS_ORIGINS", "ANTHROPIC_API_KEY", ...ENGINE_DB]);
const dist = readEnv("services/distributor/backend/.env");
for (const [k, v] of dist) if (!DIST_DROP.has(k) && k !== "SECRET_KEY" && v !== "") out.push([`DISTRIBUTOR_ENV_${k}`, v]);
const distKey = dist.find(([k]) => k === "SECRET_KEY")?.[1] ?? "";
out.push([
  "DISTRIBUTOR_ENV_SECRET_KEY",
  distKey.length >= 32 && !/change|replace|example/i.test(distKey) ? distKey : crypto.randomBytes(32).toString("base64url"),
]);

// The CRM's own login is off behind the app too; its mail and WhatsApp keys go to it alone.
const CRM_DROP = new Set(["PROSPECT_JWT_SECRET", "JWT_SECRET", "ALLOWED_ORIGINS", ...ENGINE_DB]);
for (const [k, v] of readEnv("services/crm/backend/.env")) if (!CRM_DROP.has(k) && v !== "") out.push([`CRM_ENV_${k}`, v]);

// Jobs (private to one person): its own password login is off behind the app, links in its alerts are
// set by the server itself (lib/jobsEngine.ts); its API keys go to it alone.
const JOBS_DROP = new Set(["APP_PASSWORD", "SESSION_SECRET", "APP_URL", "TRUSTED_PROXY_SECRET", "TRUSTED_OWNER_EMAIL", ...ENGINE_DB]);
for (const [k, v] of readEnv("services/jobs/.env.local")) if (!JOBS_DROP.has(k) && v !== "") out.push([`JOBS_ENV_${k}`, v]);

fs.mkdirSync("deploy", { recursive: true });
const file = path.join("deploy", "server.env");
fs.writeFileSync(file, out.map(([k, v]) => `${k}=${v}`).join("\n") + "\n", { mode: 0o600 });
console.log(`Wrote ${file} with ${out.length} settings:\n  ${out.map(([k]) => k).join("\n  ")}`);
console.log("\nIt contains secrets: paste it into Easypanel, then delete it.");
