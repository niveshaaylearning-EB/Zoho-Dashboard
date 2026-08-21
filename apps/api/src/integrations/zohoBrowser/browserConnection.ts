import { chromium, type Page } from "playwright";
import { env } from "../../config/env.js";

/**
 * There is no Zoho API for the Library's email templates (confirmed this session — see
 * memory/README "Known gaps"). This connects to a real, already-logged-in Chromium session
 * (started via `npm run launch-zoho-browser` / start-zoho-browser.bat, which opens a visible
 * window on ZOHO_BROWSER_CDP_URL and leaves it running) and finds the tab that's actually on
 * ma.zoho.in. Throws a clear, actionable error if no such session exists — callers must not
 * let this crash silently.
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

  const page = context.pages().find((p) => p.url().includes("ma.zoho.in"));
  if (!page) {
    throw new Error(
      "No tab in the Zoho browser session is on ma.zoho.in — make sure you're logged in and on " +
        "the Marketing Automation app (not redirected to the public marketing site).",
    );
  }

  return page;
}
