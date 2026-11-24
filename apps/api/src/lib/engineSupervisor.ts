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
}

const running: { stop: () => void }[] = [];

export function superviseEngine(spec: EngineSpec) {
  let child: ChildProcess | null = null;
  let stopping = false;
  let exits: number[] = [];
  const log = (msg: string) => console.log(`[${spec.name}] ${msg}`);

  const start = () => {
    const proc = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env: { ...process.env, ...spec.env, PYTHONIOENCODING: "utf-8" },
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
      if (exits.length >= 5) {
        log(`exited (code ${code}) 5 times in 10 minutes — not restarting. Check the log above, then restart the API.`);
        return;
      }
      exits.push(now);
      log(`exited (code ${code}) — restarting in 5s`);
      setTimeout(start, 5000);
    });
  };

  start();
  running.push({
    stop: () => {
      stopping = true;
      child?.kill();
    },
  });
}

export function stopAllEngines() {
  for (const r of running) r.stop();
}
