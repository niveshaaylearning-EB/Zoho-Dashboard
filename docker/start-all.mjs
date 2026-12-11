// Starts the whole Niveshaay app in one container (the root Dockerfile): the API, which starts and
// supervises every section's engine, and the website (Next.js). If either one stops, this stops too,
// so Easypanel (Docker) restarts the container cleanly rather than leaving half the app running.
//
//   API      port 4000 (and 4001 for the public email-content links)  -> api domain
//   website  port 3000                                                   -> web domain
import { spawn } from "node:child_process";

const children = [];
let stopping = false;

function start(name, command, args, opts = {}) {
  const child = spawn(command, args, { stdio: "inherit", ...opts });
  children.push(child);
  child.on("exit", (code, signal) => {
    console.log(`[start-all] ${name} stopped (${signal ?? `exit ${code}`}); stopping the container so it restarts`);
    shutdown(code ?? 1);
  });
  return child;
}

function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const c of children) if (c.exitCode === null) c.kill("SIGTERM");
  // Give the API time to stop its engines, then leave.
  setTimeout(() => process.exit(code), 15_000).unref();
  Promise.all(children.map((c) => (c.exitCode === null ? new Promise((r) => c.once("exit", r)) : null))).then(() =>
    process.exit(code),
  );
}

process.on("SIGTERM", () => shutdown(0));
process.on("SIGINT", () => shutdown(0));

// Database changes first (schema DATABASE_SCHEMA, default hub), then the API; each engine migrates its own schema.
const migrate = spawn("node", ["packages/db/dist/migrate.js"], { stdio: "inherit", cwd: "/app" });
migrate.on("exit", (code) => {
  if (code !== 0) {
    console.error(`[start-all] database migration failed (exit ${code}); not starting`);
    process.exit(code ?? 1);
  }
  start("API", "node", ["apps/api/dist/server.js"], { cwd: "/app" });
  // The website gets none of the API's keys and passwords: it only needs to run.
  start("website", "node", ["apps/web/server.js"], {
    cwd: "/web",
    env: { PATH: process.env.PATH, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", PORT: "3000", HOSTNAME: "0.0.0.0" },
  });
});
