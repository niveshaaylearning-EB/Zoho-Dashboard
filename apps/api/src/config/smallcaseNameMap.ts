import type { PortfolioCode } from "@crm/shared";

/**
 * Maps the "smallcase Name" column values found in the real FlatFee/AuM subscription export
 * (confirmed against the account's actual 2026-08-17 export) to our internal portfolio codes.
 * These are the exact strings from that file — not guesses.
 */
export const SMALLCASE_NAME_TO_PORTFOLIO_CODE: Record<string, PortfolioCode> = {
  "Green Energy Theme": "GREEN_ENERGY",
  "Niveshaay TechStack Theme": "TECHSTACK_THEME",
  "Trends Trilogy Fundamental": "TRENDS_TRILOGY",
  "Niveshaay IPO Basket Fundamental": "IPO_PORTFOLIO",
  "Niveshaay Consumer Trends Portfolio Theme": "CONSUMER_PORTFOLIO",
  "Make in India Theme": "MAKE_IN_INDIA",
  "Mid and Small Cap Focused Portfolio Fundamental": "MID_SMALL_CAP",
};

/**
 * Statuses (from the "Cycle Level Status" column) treated as an active subscriber — confirmed
 * directly by the user against the real file's filter dropdown: GRACE PERIOD and
 * SUBSCRIBED_USER_CANCELLED both still count as active (a cancelled user keeps access through
 * their current paid cycle), while REQUESTED_ACCESS and UNSUBSCRIBED do not. RENEWED (a cycle
 * that ended and rolled into the next one) is never active and counts as unsubscribed — the user,
 * 2026-12-23 (subscriberExportService puts it under "Unsubscribed").
 *
 * "ACTIVE" itself is included too — the legacy placeholder every client_portfolios row was
 * hardcoded to before real per-row statuses were persisted. Every row that already carries it
 * genuinely was an active subscriber at import time (that's the only kind of row the importer
 * ever wrote before this), so it must keep counting as active for existing data.
 */
export const ACTIVE_CYCLE_STATUSES = new Set(["SUBSCRIBED", "GRACE PERIOD", "SUBSCRIBED_USER_CANCELLED", "ACTIVE"]);
