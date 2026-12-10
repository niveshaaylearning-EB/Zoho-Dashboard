import { spawn, type ChildProcess } from "node:child_process";

/**
 * Keeps one section engine process running alongside this API (the Email tracker and Distributor
 * engines): starts it, relays its output into this log with a [name] prefix, and restarts it if it
 * exits — giving up after 5 exits in 10 minutes so a broken engine doesn't loop forever.
 */
export interface EngineSpec {
  name: string;
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  // Settings meant only for this engine arrive as <prefix><NAME> in this API's environment
  // (e.g. DISTRIBUTOR_ENV_GOOGLE_PLACES_API_KEY) and reach the engine as <NAME>. Locally each
  // engine also reads its own .env file.
  envPrefix?: string;
}

// The only parts of this API's own environment an engine inherits: what a process needs to run.
// Never the rest — this API's secrets (JWT_SECRET, Zoho/SMTP credentials, the real-send password…)
// stay here, and same-named settings (e.g. ZOHO_CLIENT_ID) can't leak into an engine by accident.
const SYSTEM_VARS = [
  "PATH", "Path", "PATHEXT", "SystemRoot", "SYSTEMROOT", "SystemDrive", "COMSPEC", "WINDIR", "TEMP", "TMP", "TMPDIR",
  "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "ProgramData", "PROGRAMDATA", "OS", "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE", "LANG", "LC_ALL", "TZ", "PLAYWRIGHT_BROWSERS_PATH",
];

function engineEnv(spec: EngineSpec): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of SYSTEM_VARS) if (process.env[k] !== undefined) out[k] = process.env[k]!;
  if (spec.envPrefix) {
    for (const [k, v] of Object.entries(process.env)) {
      if (k.startsWith(spec.envPrefix) && v !== undefined) out[k.slice(spec.envPrefix.length)] = v;
    }
  }
  return { ...out, ...spec.env, PYTHONIOENCODING: "utf-8" };
}

export interface EngineHandle {
  /** Stops the engine and waits until its process has exited (no restart). */
  stop: () => Promise<void>;
}

const running: EngineHandle[] = [];

export function superviseEngine(spec: EngineSpec): EngineHandle {
  let child: ChildProcess | null = null;
  let stopping = false;
  let exits: number[] = [];
  const log = (msg: string) => console.log(`[${spec.name}] ${msg}`);

  const start = () => {
    const proc = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env: engineEnv(spec),
      stdio: ["ignore", "pipe", "pipe"],
    });
    child = proc;
    const relay = (data: Buffer) => {
      for (const line of data.toString().split(/\r?\n/)) if (line.trim()) log(line.trim());
    };
    proc.stdout?.on("data", relay);
    proc.stderr?.on("data", relay);
    proc.on("error", (err) => log(`could not start ${spec.command}: ${err.message}`));
    proc.on("exit", (code) => {
      child = null;
      if (stopping) return;
      const now = Date.now();
      exits = exits.filter((t) => now - t < 10 * 60_000);
      // Keeps trying for as long as the API runs: an engine that can't reach the shared database for a while
      // (Wi-Fi reconnect, server maintenance) comes back by itself once it can. After 5 quick exits it slows
      // down to one attempt every 5 minutes, so a real fault doesn't flood the log.
      const slow = exits.length >= 5;
      exits.push(now);
      log(slow
        ? `exited (code ${code}) 5 times in 10 minutes — check the log above; trying again every 5 minutes`
        : `exited (code ${code}) — restarting in 5s`);
      setTimeout(() => {
        if (!stopping) start();
      }, slow ? 5 * 60_000 : 5000);
    });
  };

  start();
  const handle: EngineHandle = {
    stop: () =>
      new Promise<void>((resolve) => {
        stopping = true;
        const proc = child;
        if (!proc || proc.exitCode !== null) return resolve();
        proc.once("exit", () => resolve());
        proc.kill();
        // Don't wait forever on a stuck process.
        setTimeout(() => {
          if (proc.exitCode === null) proc.kill("SIGKILL");
          resolve();
        }, 10_000);
      }),
  };
  running.push(handle);
  return handle;
}

export function stopAllEngines() {
  for (const r of running) void r.stop();
}
