import * as XLSX from "xlsx";
import { Worker } from "node:worker_threads";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db, clients, clientPortfolios } from "@crm/db";
import { PORTFOLIOS, portfolioCodeToName, type PortfolioCode } from "@crm/shared";
import { SMALLCASE_NAME_TO_PORTFOLIO_CODE, ACTIVE_CYCLE_STATUSES } from "../config/smallcaseNameMap.js";
import { CANONICAL_ZOHO_LISTS } from "../config/canonicalZohoLists.js";
import { subscribeLeadToList } from "../integrations/zoho/subscribeClient.js";

export interface ParsedContact {
  email: string;
  firstName: string;
  phone: string;
  /** Raw "Cycle Level Status" value from the file (SUBSCRIBED, GRACE PERIOD, UNSUBSCRIBED, etc.) */
  cycleStatus: string;
}

/** "ANKUR" / "ankur" / "Ankur" all normalize to "Ankur". */
function toTitleCase(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

const REQUIRED_COLUMNS = ["smallcase Name", "Cycle Level Status", "Latest Cycle?", "Email", "Contact", "Name"];

/**
 * Parses the real subscription/billing-cycle export (confirmed structure, 2026-08-17 file) into
 * every basket at once — one row per billing cycle per client, so the same person can appear
 * many times; only each client's most recent cycle ("Latest Cycle?" === true) is kept. Every
 * status is kept (not just "active" ones) along with the raw status string, so downstream
 * consumers can decide who counts as active (ACTIVE_CYCLE_STATUSES: SUBSCRIBED, GRACE PERIOD,
 * SUBSCRIBED_USER_CANCELLED — confirmed with the user directly) versus who's kept only for the
 * subscriber-status export (REQUESTED_ACCESS, UNSUBSCRIBED, or anything else). Rows missing an
 * email or phone are dropped rather than guessed at. Only the first word of the Name column is
 * kept (title-cased); a blank name becomes "Investor" rather than being guessed from the email —
 * both confirmed with the user directly.
 */
export function parseAllActiveSubscribersFromWorkbook(buffer: Buffer): {
  contactsByPortfolio: Record<PortfolioCode, ParsedContact[]>;
  totalRowsInFile: number;
} {
  const wb = XLSX.read(buffer, { type: "buffer" });
  const sheet = wb.Sheets["FlatFee"] ?? wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" }) as unknown[][];
  const header = (rows[0] ?? []) as string[];
  const idx = (name: string) => header.indexOf(name);

  const missing = REQUIRED_COLUMNS.filter((c) => idx(c) === -1);
  if (missing.length > 0) {
    throw new Error(`This file is missing expected column(s): ${missing.join(", ")}`);
  }

  const iSmallcase = idx("smallcase Name");
  const iCycleStatus = idx("Cycle Level Status");
  const iLatestCycle = idx("Latest Cycle?");
  const iEmail = idx("Email");
  const iContact = idx("Contact");
  const iName = idx("Name");

  const byPortfolioByEmail: Record<string, Map<string, ParsedContact>> = {};
  for (const p of PORTFOLIOS) byPortfolioByEmail[p.code] = new Map();

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (r[iLatestCycle] !== true) continue;

    const portfolioCode = SMALLCASE_NAME_TO_PORTFOLIO_CODE[String(r[iSmallcase])];
    if (!portfolioCode) continue;

    const email = String(r[iEmail] ?? "").trim();
    const phone = String(r[iContact] ?? "").trim();
    if (!email || !phone) continue;

    const fullName = String(r[iName] ?? "").trim();
    const [firstWord] = fullName.split(/\s+/).filter(Boolean);
    byPortfolioByEmail[portfolioCode].set(email, {
      email,
      firstName: firstWord ? toTitleCase(firstWord) : "Investor",
      phone,
      cycleStatus: String(r[iCycleStatus] ?? "").trim(),
    });
  }

  const contactsByPortfolio = Object.fromEntries(
    Object.entries(byPortfolioByEmail).map(([code, m]) => [code, [...m.values()]]),
  ) as Record<PortfolioCode, ParsedContact[]>;

  return { contactsByPortfolio, totalRowsInFile: Math.max(rows.length - 1, 0) };
}

/**
 * Same as parseAllActiveSubscribersFromWorkbook, but run in a worker thread so this CPU-bound
 * parse (~44s for the real ~227k-row export) doesn't freeze the whole API for every other
 * user while it runs — confirmed via a direct test that even /health stops responding
 * without this.
 */
export function parseAllActiveSubscribersInWorker(
  buffer: Buffer,
): Promise<{ contactsByPortfolio: Record<PortfolioCode, ParsedContact[]>; totalRowsInFile: number }> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../workers/audienceFileParseWorker.js", import.meta.url), {
      workerData: { buffer },
    });
    worker.once(
      "message",
      (
        msg:
          | { ok: true; result: { contactsByPortfolio: Record<PortfolioCode, ParsedContact[]>; totalRowsInFile: number } }
          | { ok: false; error: string },
      ) => {
        worker.terminate();
        if (msg.ok) resolve(msg.result);
        else reject(new Error(msg.error));
      },
    );
    worker.once("error", (err) => {
      worker.terminate();
      reject(err);
    });
  });
}

/**
 * Current file-imported ACTIVE audience size per portfolio, for the "old vs new" confirmation
 * summary — matches what actually gets pushed to Zoho, not the full stored set (which now also
 * includes non-active statuses kept only for the subscriber-status export).
 */
export async function getCurrentFileImportCounts(): Promise<Record<string, number>> {
  const rows = await db
    .select({ portfolioCode: clientPortfolios.portfolioCode, count: sql<number>`count(*)::int` })
    .from(clientPortfolios)
    .where(
      and(
        isNotNull(clientPortfolios.sourceListKey),
        sql`${clientPortfolios.subscriptionStatus} in (${sql.join(
          [...ACTIVE_CYCLE_STATUSES].map((s) => sql`${s}`),
          sql`, `,
        )})`,
      ),
    )
    .groupBy(clientPortfolios.portfolioCode);

  const counts: Record<string, number> = {};
  for (const r of rows) counts[r.portfolioCode] = r.count;
  return counts;
}

export interface ReplaceResult {
  clientsCreated: number;
  clientsUpdated: number;
  portfolioLinksCreated: number;
  portfolioLinksRemoved: number;
}

/** Replaces one portfolio's file-imported audience in our own DB. */
export async function replacePortfolioAudience(portfolioCode: PortfolioCode, contacts: ParsedContact[]): Promise<ReplaceResult> {
  const portfolioName = portfolioCodeToName(portfolioCode);

  const removed = await db
    .delete(clientPortfolios)
    .where(and(eq(clientPortfolios.portfolioCode, portfolioCode), isNotNull(clientPortfolios.sourceListKey)))
    .returning();

  let clientsCreated = 0;
  let clientsUpdated = 0;
  let portfolioLinksCreated = 0;

  for (const c of contacts) {
    const existing = await db.select().from(clients).where(eq(clients.email, c.email)).limit(1);
    let client = existing[0];

    if (!client) {
      const inserted = await db
        .insert(clients)
        .values({
          clientCode: `CL-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
          firstName: c.firstName,
          email: c.email,
          phone: c.phone,
        })
        .onConflictDoNothing({ target: clients.email })
        .returning();
      client = inserted[0];
      if (client) clientsCreated++;
      else client = (await db.select().from(clients).where(eq(clients.email, c.email)).limit(1))[0];
    } else {
      await db.update(clients).set({ firstName: c.firstName, phone: c.phone }).where(eq(clients.id, client.id));
      clientsUpdated++;
    }
    if (!client) continue;

    const linked = await db
      .insert(clientPortfolios)
      .values({
        clientId: client.id,
        portfolioCode,
        portfolioName,
        sourceListKey: "file-import",
        subscriptionStatus: c.cycleStatus || "ACTIVE",
      })
      .onConflictDoNothing({ target: [clientPortfolios.clientId, clientPortfolios.portfolioCode] })
      .returning();
    if (linked[0]) portfolioLinksCreated++;
  }

  return { clientsCreated, clientsUpdated, portfolioLinksCreated, portfolioLinksRemoved: removed.length };
}

/** Replaces every portfolio's file-imported audience in one go, one basket after another. */
export async function replaceAllPortfolioAudiences(
  contactsByPortfolio: Record<string, ParsedContact[]>,
): Promise<Record<string, ReplaceResult>> {
  const results: Record<string, ReplaceResult> = {};
  for (const p of PORTFOLIOS) {
    results[p.code] = await replacePortfolioAudience(p.code, contactsByPortfolio[p.code] ?? []);
  }
  return results;
}

/**
 * Pushes one basket's contacts into its canonical Zoho list, 5 at a time. This account's real
 * rate limit for listsubscribe is unconfirmed, so at ~21,000 contacts total across every
 * basket this can genuinely take a long time — the caller (pushAllBasketsToZohoInBackground)
 * runs it without blocking the HTTP response, per the user's explicit "just run it, however
 * long it takes" instruction.
 */
async function pushBasketToZoho(zohoListKey: string, contacts: ParsedContact[]): Promise<{ pushed: number; failed: number }> {
  const CONCURRENCY = 5;
  let pushed = 0;
  let failed = 0;

  for (let i = 0; i < contacts.length; i += CONCURRENCY) {
    const batch = contacts.slice(i, i + CONCURRENCY);
    const results = await Promise.allSettled(batch.map((c) => subscribeLeadToList(zohoListKey, c)));
    for (const r of results) {
      if (r.status === "fulfilled") pushed++;
      else failed++;
    }
  }

  return { pushed, failed };
}

/**
 * Fire-and-forget: pushes every basket's contacts into its canonical Zoho list, logging
 * progress to the server console rather than blocking whoever triggered the update. Never
 * throws — a failed basket is logged and the rest continue.
 */
export function pushAllBasketsToZohoInBackground(contactsByPortfolio: Record<string, ParsedContact[]>): void {
  void (async () => {
    console.log("[audience-file] starting background Zoho push for all baskets...");
    for (const p of PORTFOLIOS) {
      // Only active subscribers get pushed to Zoho for real communications — non-active
      // statuses are stored (see replacePortfolioAudience) purely for the subscriber-status
      // export, never sent to.
      const contacts = (contactsByPortfolio[p.code] ?? []).filter((c) => ACTIVE_CYCLE_STATUSES.has(c.cycleStatus));
      const listKey = CANONICAL_ZOHO_LISTS[p.code];
      if (contacts.length === 0) continue;
      const start = Date.now();
      try {
        const { pushed, failed } = await pushBasketToZoho(listKey, contacts);
        console.log(
          `[audience-file] ${p.name}: pushed ${pushed}/${contacts.length} to Zoho (${failed} failed) in ${Math.round((Date.now() - start) / 1000)}s`,
        );
      } catch (err) {
        console.error(`[audience-file] ${p.name}: Zoho push failed entirely:`, err);
      }
    }
    console.log("[audience-file] background Zoho push for all baskets finished.");
  })();
}
