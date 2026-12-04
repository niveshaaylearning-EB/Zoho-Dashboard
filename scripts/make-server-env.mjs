// Builds the API service's environment for the hosted server (Easypanel) from this PC's settings:
//   apps/api/.env                      -> as-is, except the address/production values below
//   services/email-tracker/.env        -> EMAIL_TRACKER_ENV_<NAME>  (only that engine sees them)
//   services/distributor/backend/.env  -> DISTRIBUTOR_ENV_<NAME>    (only that engine sees them)
//   services/crm/backend/.env          -> CRM_ENV_<NAME>            (only that engine sees them)
//   services/jobs/.env.local           -> JOBS_ENV_<NAME>           (only that engine sees them)
//
// Usage (from the repo root):
//   node scripts/make-server-env.mjs --web https://<web address> \
//        --content https://<content address> --database-url "<Easypanel Postgres URL>"
//
// Writes deploy/server.env (git-ignored). It contains every secret: paste it into the API service's
// Environment in Easypanel, then delete the file. Nothing is printed except the setting names.
import fs from "node:fs";
import path from "node:path";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
for (const k of ["web", "content", "database-url"]) {
  if (!args[k]) {
    console.error(`Missing --${k}. See the usage at the top of this file.`);
    process.exit(1);
  }
}

function readEnv(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_][A-Z0-9_]*=/.test(l))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]);
}

// Local-only settings that must not go to the server, and values the server sets itself.
const DROP = new Set(["PORT", "CONTENT_PORT", "ZOHO_BROWSER_CDP_URL", "DATABASE_URL", "WEB_ORIGIN", "NEXT_PUBLIC_API_URL", "PUBLIC_BASE_URL"]);
const out = [];
for (const [k, v] of readEnv("apps/api/.env")) if (!DROP.has(k)) out.push([k, v]);
out.push(
  ["DATABASE_URL", args["database-url"]],
  ["WEB_ORIGIN", args.web.replace(/\/$/, "")],
  // The public email-content links Zoho fetches (the API's port 4001).
  ["PUBLIC_BASE_URL", args.content.replace(/\/$/, "")],
  ["AUTO_TUNNEL", "false"],
  ["TEMPLATE_SYNC_INTERVAL_MINUTES", "0"],
);
// The Distributor's own login is off behind the app; these are its working keys only.
const DIST_DROP = new Set(["BOOTSTRAP_ADMIN_PASSWORD", "CORS_ORIGINS", "ANTHROPIC_API_KEY"]);
for (const [k, v] of readEnv("services/email-tracker/.env")) out.push([`EMAIL_TRACKER_ENV_${k}`, v]);
for (const [k, v] of readEnv("services/distributor/backend/.env")) if (!DIST_DROP.has(k)) out.push([`DISTRIBUTOR_ENV_${k}`, v]);
// The CRM's own login is off behind the app too; its database (DATABASE_URL, its own PostgreSQL),
// mail and WhatsApp keys go to it alone.
const CRM_DROP = new Set(["PROSPECT_JWT_SECRET", "JWT_SECRET", "ALLOWED_ORIGINS"]);
for (const [k, v] of readEnv("services/crm/backend/.env")) if (!CRM_DROP.has(k)) out.push([`CRM_ENV_${k}`, v]);
// Jobs (private to one person): its own password login is off behind the app, links in its alerts
// and its database folder are set by the server itself (lib/jobsEngine.ts, Dockerfile); its API keys go to it alone.
const JOBS_DROP = new Set(["APP_PASSWORD", "SESSION_SECRET", "APP_URL", "PGLITE_DIR", "TRUSTED_PROXY_SECRET", "TRUSTED_OWNER_EMAIL"]);
for (const [k, v] of readEnv("services/jobs/.env.local")) if (!JOBS_DROP.has(k) && v !== "") out.push([`JOBS_ENV_${k}`, v]);

fs.mkdirSync("deploy", { recursive: true });
const file = path.join("deploy", "server.env");
fs.writeFileSync(file, out.map(([k, v]) => `${k}=${v}`).join("\n") + "\n", { mode: 0o600 });
console.log(`Wrote ${file} with ${out.length} settings:\n  ${out.map(([k]) => k).join("\n  ")}`);
console.log("\nIt contains secrets: paste it into Easypanel, then delete it.");
