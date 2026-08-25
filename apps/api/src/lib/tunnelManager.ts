import { spawn, type ChildProcess } from "node:child_process";
import { env } from "../config/env.js";

/**
 * Self-managed Cloudflare quick tunnel so Zoho can fetch rendered email content from this
 * dev machine. Quick tunnels are ephemeral by design (Cloudflare can drop them, and this
 * project has hit that live more than once — the URL just stops resolving with no warning).
 * Rather than rely on a human noticing and manually restarting + editing .env + restarting the
 * API, the API process owns the tunnel's whole lifecycle: spawns it, captures its assigned
 * URL, restarts it if the process dies, and periodically self-checks that the URL is actually
 * still reachable (catches silent DNS-level death even if the child process looks alive).
 *
 * Tunnels env.CONTENT_PORT — the separate, minimal content-only app (see contentApp.ts) — not
 * the main app's port. Confirmed live this session: this used to tunnel the main app's port,
 * which meant every authenticated route (login, client PII, real-send actions) was reachable
 * from the public *.trycloudflare.com URL, protected only by the app's own auth. Only the
 * content route needs to be public.
 *
 * Set AUTO_TUNNEL=false once a real permanent solution (a named tunnel on your own domain, or
 * actual hosting) is in place — this backs off and just uses the static PUBLIC_BASE_URL.
 */

const URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;
const MAX_RESTARTS_PER_WINDOW = 5;
const RESTART_WINDOW_MS = 5 * 60 * 1000;
const HEALTH_CHECK_INTERVAL_MS = 3 * 60 * 1000;
const STARTUP_TIMEOUT_MS = 20_000;

let currentUrl: string | null = null;
let child: ChildProcess | null = null;
let restartTimestamps: number[] = [];
let pausedUntil = 0;
let shuttingDown = false;

function log(msg: string): void {
  console.log(`[tunnel] ${msg}`);
}

function spawnTunnel(): Promise<void> {
  return new Promise((resolve) => {
    log(`starting cloudflared tunnel -> http://localhost:${env.CONTENT_PORT}`);
    const proc = spawn("cloudflared", ["tunnel", "--url", `http://localhost:${env.CONTENT_PORT}`]);
    child = proc;
    let resolved = false;
    let buffer = "";

    const onData = (data: Buffer) => {
      buffer += data.toString();
      const match = buffer.match(URL_PATTERN);
      if (match && !resolved) {
        currentUrl = match[0];
        resolved = true;
        log(`tunnel ready at ${currentUrl}`);
        resolve();
      }
    };
    proc.stdout?.on("data", onData);
    proc.stderr?.on("data", onData);

    proc.on("exit", (code) => {
      currentUrl = null;
      child = null;
      if (!resolved) resolve();
      if (shuttingDown) return;
      log(`cloudflared exited (code ${code}) — will restart`);
      scheduleRestart();
    });
    proc.on("error", (err) => {
      log(`cloudflared failed to start: ${err.message}`);
      if (!resolved) resolve();
    });

    setTimeout(() => {
      if (!resolved) {
        resolved = true;
        log("timed out waiting for a tunnel URL — will keep retrying in the background");
        resolve();
      }
    }, STARTUP_TIMEOUT_MS);
  });
}

function scheduleRestart(): void {
  const now = Date.now();
  if (now < pausedUntil) return;

  restartTimestamps = restartTimestamps.filter((t) => now - t < RESTART_WINDOW_MS);
  if (restartTimestamps.length >= MAX_RESTARTS_PER_WINDOW) {
    log(`restarted ${MAX_RESTARTS_PER_WINDOW} times in ${RESTART_WINDOW_MS / 60000} min — pausing before trying again`);
    pausedUntil = now + RESTART_WINDOW_MS;
    setTimeout(() => void spawnTunnel(), RESTART_WINDOW_MS);
    return;
  }
  restartTimestamps.push(now);
  setTimeout(() => void spawnTunnel(), 2000);
}

function startHealthChecks(): void {
  setInterval(() => {
    void (async () => {
      if (!currentUrl) return;
      try {
        const res = await fetch(`${currentUrl}/health`, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) throw new Error(`status ${res.status}`);
      } catch (err) {
        log(`health check failed (${(err as Error).message}) — restarting tunnel`);
        currentUrl = null;
        child?.kill();
      }
    })();
  }, HEALTH_CHECK_INTERVAL_MS);
}

export async function startTunnelManager(): Promise<void> {
  if (!env.AUTO_TUNNEL) {
    log("AUTO_TUNNEL=false — using static PUBLIC_BASE_URL, not managing a tunnel");
    return;
  }
  await spawnTunnel();
  startHealthChecks();
}

/** Kills the managed tunnel process — call on server shutdown so tsx watch reloads (or any
 * restart) don't leak an orphaned cloudflared process per reload. */
export function stopTunnelManager(): void {
  shuttingDown = true;
  child?.kill();
}

/** The tunnel's current live URL if auto-managed and up, otherwise the static configured one. */
export function getPublicBaseUrl(): string {
  return currentUrl ?? env.PUBLIC_BASE_URL;
}
