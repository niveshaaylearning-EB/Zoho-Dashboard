import { parentPort, workerData } from "node:worker_threads";
import type { PortfolioCode } from "@crm/shared";
import { parseActiveSubscribersFromWorkbook } from "../services/audienceFileImportService.js";

/**
 * Runs the CPU-bound xlsx parse off the main thread. Parsing the real ~227k-row export
 * synchronously on the main thread was confirmed (this session) to freeze the whole API for
 * everyone else for the ~44s it takes — even /health stopped responding during that window.
 */
try {
  const { buffer, portfolioCode } = workerData as { buffer: Buffer; portfolioCode: PortfolioCode };
  const result = parseActiveSubscribersFromWorkbook(Buffer.from(buffer), portfolioCode);
  parentPort!.postMessage({ ok: true, result });
} catch (err) {
  parentPort!.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
}
