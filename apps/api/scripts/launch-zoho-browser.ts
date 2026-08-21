/**
 * Opens a visible Chromium window with its remote-debugging port exposed at ZOHO_BROWSER_CDP_URL,
 * navigated to the Zoho Marketing Automation email templates library. Log into Zoho in this
 * window and leave it open — "Sync from Zoho" (and the scheduled sync in server.ts) both connect
 * to this same session over CDP. No Zoho API exists for this; see
 * src/integrations/zohoBrowser/browserConnection.ts for why.
 *
 * Uses a PERSISTENT browser profile (stored in .zoho-browser-profile/, gitignored) so the Zoho
 * login is remembered across runs — you only need to log in again once that session actually
 * expires, not every time you start this script.
 */
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import { env } from "../src/config/env.js";

async function main() {
  const port = new URL(env.ZOHO_BROWSER_CDP_URL).port || "9333";
  const userDataDir = fileURLToPath(new URL("../.zoho-browser-profile", import.meta.url));

  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    viewport: { width: 1400, height: 900 },
    args: [`--remote-debugging-port=${port}`],
  });

  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(`https://ma.zoho.in/ma/newui/org${env.ZOHO_MA_ORG_ID}#/portal/ws/0/library/email-templates/list`);
  console.log(`Zoho browser open on CDP port ${port}, using persistent profile at ${userDataDir}.`);
  console.log("Log in now (first run only) and leave this window running.");
  await new Promise(() => {}); // keep process (and browser) alive until closed manually
}

main().catch((err) => {
  console.error("Failed to launch Zoho browser:", err);
  process.exit(1);
});
