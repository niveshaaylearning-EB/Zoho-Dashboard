import { parentPort, workerData } from "node:worker_threads";
import { parseAllActiveSubscribersFromWorkbook } from "../services/audienceFileImportService.js";

/**
 * Runs the CPU-bound xlsx parse off the main thread. Parsing the real ~227k-row export
 * synchronously on the main thread was confirmed (this session) to freeze the whole API for
 * everyone else for the ~44s it takes — even /health stopped responding during that window.
 */
try {
  const { buffer } = workerData as { buffer: Buffer };
  const result = parseAllActiveSubscribersFromWorkbook(Buffer.from(buffer));
  parentPort!.postMessage({ ok: true, result });
} catch (err) {
  parentPort!.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
}
