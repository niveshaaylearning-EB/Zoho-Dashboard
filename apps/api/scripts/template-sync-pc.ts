/**
 * The Zoho template sync, on its own, for the PC once the dashboard runs on the server.
 *
 * Zoho Marketing Automation has no API for email templates, so the sync reads them through the signed-in
 * Zoho window on this PC (start-zoho-browser.bat) and saves new and changed ones straight into the shared
 * database, which the live dashboard reads. This program does nothing else: no screens, no sending, none
 * of the dashboard's other automatic jobs, so it is safe next to the server.
 *
 *   - Every TEMPLATE_SYNC_INTERVAL_MINUTES (apps/api/.env, default 60), and once a minute after it starts.
 *   - Skips a run while the full dashboard runs on this PC (it syncs by itself then) and while the Zoho
 *     window isn't open; tries again next time. A database lock keeps two syncs from ever overlapping.
 *
 * Started hidden at sign-in by the Windows task "Niveshaay Zoho template sync" (scripts/template-sync-
 * task.ps1); its log is logs/template-sync.log. Run by hand from apps/api:  npm run template-sync
 */
import { env } from "../src/config/env.js";
import { syncEmailTemplatesFromZoho } from "../src/services/templateSyncService.js";

const minutes = env.TEMPLATE_SYNC_INTERVAL_MINUTES > 0 ? env.TEMPLATE_SYNC_INTERVAL_MINUTES : 60;
const log = (msg: string) => console.log(`${new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}  ${msg}`);

async function dashboardRunsHere(): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${env.PORT}/health`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

let running = false;
async function run() {
  if (running) return;
  running = true;
  try {
    if (await dashboardRunsHere()) {
      log("skipped: the dashboard is running on this PC and syncs the templates itself");
      return;
    }
    const r = await syncEmailTemplatesFromZoho();
    if (r.ok) {
      log(`synced: ${r.created ?? 0} new, ${r.updated ?? 0} updated, ${r.unchanged ?? 0} unchanged` +
        ` (${r.skippedNoContent ?? 0} without readable content, ${r.skippedError ?? 0} failed to load)`);
    } else {
      log(`not synced: ${r.reason ?? "unknown reason"} (is the Zoho window open and signed in? start-zoho-browser.bat)`);
    }
  } catch (err) {
    log(`sync failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    running = false;
  }
}

if (process.argv.includes("--once")) {
  // One sync now, then exit (npm run template-sync -- --once).
  void run().then(() => process.exit(0));
} else {
  log(`started; syncing every ${minutes} minute(s)`);
  setTimeout(() => void run(), 60_000);
  setInterval(() => void run(), minutes * 60_000);
}
