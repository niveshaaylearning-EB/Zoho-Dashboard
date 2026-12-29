import { createApp } from "./app.js";
import { createContentApp } from "./contentApp.js";
import { env } from "./config/env.js";
import { startWhatsAppWorker } from "./queue/whatsappWorker.js";
import { closeRedisConnection } from "./queue/connection.js";
import { syncEmailTemplatesFromZoho } from "./services/templateSyncService.js";
import { startTunnelManager, stopTunnelManager } from "./lib/tunnelManager.js";
import { startEmailTrackerEngine } from "./lib/emailTrackerEngine.js";
import { startDistributorEngine } from "./lib/distributorEngine.js";
import { startCrmEngine } from "./lib/crmEngine.js";
import { startBusinessEngine } from "./lib/businessEngine.js";
import { startJobsEngine } from "./lib/jobsEngine.js";
import { stopAllEngines } from "./lib/engineSupervisor.js";
import { startExpoScheduler, stopExpoScheduler } from "./expo/scheduler.js";
import { startWhatsappScheduler, stopWhatsappScheduler } from "./whatsapp/scheduler.js";
import { startAutoAccept, stopAutoAccept } from "./whatsapp/autoAccept.js";

// The database is a remote server now, so a failed query in some background task (a network blip, the
// server restarting) is a normal event: log it, don't let one forgotten .catch() stop the whole app and
// every section with it (on the PC nothing restarts it).
process.on("unhandledRejection", (reason) => {
  console.error("[api] unhandled promise rejection:", reason instanceof Error ? reason.stack ?? reason.message : reason);
});

const app = createApp();
const server = app.listen(env.PORT, () => {
  console.log(`CRM API listening on http://localhost:${env.PORT} (ZOHO_MOCK=${env.ZOHO_MOCK})`);
});
// Node's default is 5 minutes per request; a large upload (mail history, an audience file) on a slow
// connection can take longer.
server.requestTimeout = 20 * 60_000;

// Separate, minimal app for just the public email-content route — the only thing the tunnel
// below ever exposes. Never reachable from outside this machine unless CONTENT_PORT itself is
// deliberately exposed some other way.
const contentApp = createContentApp();
const contentServer = contentApp.listen(env.CONTENT_PORT, () => {
  console.log(`CRM content app listening on http://localhost:${env.CONTENT_PORT}`);
});

// Self-manages a Cloudflare quick tunnel (spawn, capture URL, auto-restart on death) so email
// content stays reachable by Zoho without anyone having to notice it died and fix it by hand.
// Tunnels CONTENT_PORT only — see lib/tunnelManager.ts.
void startTunnelManager();

// The Email tracker section's Python engine — local only, reached through /api/email-tracker.
startEmailTrackerEngine();
// The Distributor section's server and screens — local only, reached through /distributor-app.
startDistributorEngine();
// The CRM section's server — local only, reached through /crm-app (which also serves its screens).
startCrmEngine();
// The Business analysis section's server — local only, reached through /business-app (which also serves its screens).
startBusinessEngine();
// Jobs (private to one person) — local only, reached through /jobs-app.
startJobsEngine();
// Expo's scheduled discovery runs (daily/weekly), inside this process so they run wherever it's deployed.
void startExpoScheduler().catch((err) => console.error("[expo] scheduler failed to start:", err));
// WhatsApp section: background refresh of the SalesIQ chats (idle until SALESIQ_* is set).
startWhatsappScheduler();
startAutoAccept();

const worker = env.REDIS_URL ? startWhatsAppWorker() : null;
if (worker) {
  console.log("WhatsApp batch-send worker started");
} else {
  console.log("REDIS_URL not set — WhatsApp send/test-send will fail until it's configured");
}

// Scheduled Zoho template sync — only succeeds when a logged-in Zoho browser session (see
// integrations/zohoBrowser/) happens to be open; otherwise logs the informative skip reason
// and tries again next interval. Never throws unhandled — a failed attempt must not crash the server.
let syncInterval: ReturnType<typeof setInterval> | null = null;
if (env.TEMPLATE_SYNC_INTERVAL_MINUTES > 0) {
  const run = async () => {
    try {
      const result = await syncEmailTemplatesFromZoho();
      if (result.ok) {
        console.log(
          `[template-sync] created=${result.created} updated=${result.updated} unchanged=${result.unchanged} ` +
            `skippedNoContent=${result.skippedNoContent} skippedError=${result.skippedError} (of ${result.total})`,
        );
      } else {
        console.log(`[template-sync] skipped: ${result.reason}`);
      }
    } catch (err) {
      console.error("[template-sync] unexpected error:", err);
    }
  };
  syncInterval = setInterval(run, env.TEMPLATE_SYNC_INTERVAL_MINUTES * 60 * 1000);
  console.log(`Scheduled Zoho template sync every ${env.TEMPLATE_SYNC_INTERVAL_MINUTES} minute(s)`);
}

async function shutdown() {
  server.close();
  contentServer.close();
  stopTunnelManager();
  stopAllEngines();
  stopExpoScheduler();
  stopWhatsappScheduler();
  stopAutoAccept();
  if (worker) await worker.close();
  if (syncInterval) clearInterval(syncInterval);
  await closeRedisConnection();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
