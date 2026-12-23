// Starts the whole Niveshaay app in one container (the root Dockerfile): the API, which starts and
// supervises every section's engine, the website (Next.js), and a small router in front of them so the
// whole app is served on ONE address. If any of them stops, this stops too, so Easypanel (Docker)
// restarts the container cleanly rather than leaving half the app running.
//
//   router   port 80 (PUBLIC_PORT)  <- the app's one domain points here
//     /api/communications/<id>/content/email   -> content app, 127.0.0.1:4001 (public email content Zoho fetches)
//     /api/..., /distributor-app, /crm-app, /business-app, /jobs-app -> API, 127.0.0.1:4000
//     everything else                          -> website, 127.0.0.1:3001
//   Nothing else of the API (e.g. /internal, engine-to-app only) is reachable from outside.
import { spawn } from "node:child_process";
import http from "node:http";

const PUBLIC_PORT = Number(process.env.PUBLIC_PORT ?? 80);
// Fixed inside the container. Easypanel sets its own PORT (3000) for every app; the API must not take
// it, or it would clash with what the health check (and the router) expect.
const API_PORT = 4000;
const CONTENT_PORT = 4001;
const WEB_PORT = 3001;
process.env.PORT = String(API_PORT);
process.env.CONTENT_PORT = String(CONTENT_PORT);

const children = [];
let stopping = false;
let router = null;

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
  router?.close();
  for (const c of children) if (c.exitCode === null) c.kill("SIGTERM");
  // Give the API time to stop its engines, then leave.
  setTimeout(() => process.exit(code), 15_000).unref();
  Promise.all(children.map((c) => (c.exitCode === null ? new Promise((r) => c.once("exit", r)) : null))).then(() =>
    process.exit(code),
  );
}

process.on("SIGTERM", () => shutdown(0));
process.on("SIGINT", () => shutdown(0));

// ---- The router ----
const CONTENT_PATH = /^\/api\/communications\/[^/]+\/content\/email$/;
const API_PATH = /^\/(api|distributor-app|crm-app|business-app|jobs-app)(\/|$)/;
// Connection-level headers belong to one hop only; everything else (cookies, X-Forwarded-For from
// Easypanel's proxy, Host) passes through unchanged, so the API still sees each visitor's real address.
const HOP = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer"]);
const agent = new http.Agent({ keepAlive: true });

function targetPort(method, url) {
  const path = url.split("?")[0];
  if ((method === "GET" || method === "HEAD") && CONTENT_PATH.test(path)) return CONTENT_PORT;
  if (API_PATH.test(path)) return API_PORT;
  return WEB_PORT;
}

function strip(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) if (!HOP.has(k)) out[k] = v;
  return out;
}

function startRouter() {
  router = http.createServer((req, res) => {
    const upstream = http.request(
      { host: "127.0.0.1", port: targetPort(req.method, req.url), method: req.method, path: req.url, headers: strip(req.headers), agent },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.statusMessage, strip(up.headers));
        up.pipe(res);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
        res.end("The dashboard is starting up. Please try again in a minute.");
      } else res.destroy();
    });
    res.on("close", () => {
      if (!res.writableFinished) upstream.destroy();
    });
    req.pipe(upstream);
  });
  // Large uploads (audience files) may take a while; the API and website keep their own limits.
  router.requestTimeout = 0;
  router.on("error", (e) => {
    console.error(`[start-all] router could not listen on port ${PUBLIC_PORT}: ${e.message}`);
    shutdown(1);
  });
  router.listen(PUBLIC_PORT, "0.0.0.0", () => console.log(`[start-all] app on port ${PUBLIC_PORT}`));
}

// Database changes first (schema DATABASE_SCHEMA, default hub), then the API; each engine migrates its own schema.
const migrate = spawn("node", ["packages/db/dist/migrate.js"], { stdio: "inherit", cwd: "/app" });
migrate.on("exit", (code) => {
  if (code !== 0) {
    console.error(`[start-all] database migration failed (exit ${code}); not starting`);
    process.exit(code ?? 1);
  }
  start("API", "node", ["apps/api/dist/server.js"], { cwd: "/app" });
  // The website gets none of the API's keys and passwords: it only needs to run (inside the container only).
  start("website", "node", ["apps/web/server.js"], {
    cwd: "/web",
    env: { PATH: process.env.PATH, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", PORT: String(WEB_PORT), HOSTNAME: "127.0.0.1" },
  });
  startRouter();
});
