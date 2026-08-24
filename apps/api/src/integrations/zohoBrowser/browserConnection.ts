import { chromium, type Page } from "playwright";
import { env } from "../../config/env.js";

/**
 * There is no Zoho API for the Library's email templates (confirmed this session — see
 * memory/README "Known gaps"). This connects to a real, already-logged-in Chromium session
 * (started via `npm run launch-zoho-browser` / start-zoho-browser.bat, which opens a visible
 * window on ZOHO_BROWSER_CDP_URL and leaves it running) and finds the tab that's actually on
 * the Marketing Automation app. Throws a clear, actionable error if no such session exists —
 * callers must not let this crash silently.
 *
 * Zoho has since folded Marketing Automation into Zoho CRM Plus (confirmed live: the account's
 * logged-in session now sits at crmplus.zoho.in/<org-slug>/.../index.do/cxapp/ma/newui/..., not
 * the standalone ma.zoho.in this originally targeted) — match on the "/cxapp/ma/" path segment
 * that's unique to the embedded MA app, not the old domain.
 */
export async function getZohoPage(): Promise<Page> {
  let browser;
  try {
    browser = await chromium.connectOverCDP(env.ZOHO_BROWSER_CDP_URL);
  } catch (err) {
    throw new Error(
      `Could not connect to a Zoho browser session at ${env.ZOHO_BROWSER_CDP_URL} — run ` +
        `"npm run launch-zoho-browser" (or start-zoho-browser.bat) and log into Zoho first. (${(err as Error).message})`,
    );
  }

  const context = browser.contexts()[0];
  if (!context) {
    throw new Error("Zoho browser session has no open pages — log into Zoho in that window first.");
  }

  const page = context.pages().find((p) => p.url().includes("/cxapp/ma/"));
  if (!page) {
    throw new Error(
      "No tab in the Zoho browser session is on the Marketing Automation app (crmplus.zoho.in/.../cxapp/ma/...) " +
        "— make sure you're logged in and on that app (not redirected to the public marketing site).",
    );
  }

  return page;
}
