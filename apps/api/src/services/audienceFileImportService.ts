import * as XLSX from "xlsx";
import { Worker } from "node:worker_threads";
import { and, eq, isNotNull } from "drizzle-orm";
import { db, clients, clientPortfolios } from "@crm/db";
import { portfolioCodeToName, type PortfolioCode } from "@crm/shared";
import { SMALLCASE_NAME_TO_PORTFOLIO_CODE, ACTIVE_CYCLE_STATUSES } from "../config/smallcaseNameMap.js";
import { subscribeLeadToList } from "../integrations/zoho/subscribeClient.js";

export interface ParsedContact {
  email: string;
  firstName: string;
  lastName?: string;
  phone: string;
}

const REQUIRED_COLUMNS = ["smallcase Name", "Cycle Level Status", "Latest Cycle?", "Email", "Contact", "Name"];

/**
 * Parses the real subscription/billing-cycle export (confirmed structure, 2026-08-17 file):
 * one row per billing cycle per client, so the same person can appear many times. "Active
 * subscriber" = their most recent cycle ("Latest Cycle?" === true) has a status in
 * ACTIVE_CYCLE_STATUSES — confirmed with the user directly (SUBSCRIBED, GRACE PERIOD, and
 * SUBSCRIBED_USER_CANCELLED all count; REQUESTED_ACCESS and UNSUBSCRIBED don't). Rows missing
 * an email or phone are dropped rather than guessed at.
 */
export function parseActiveSubscribersFromWorkbook(
  buffer: Buffer,
  portfolioCode: PortfolioCode,
): { contacts: ParsedContact[]; totalRowsInFile: number } {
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

  const targetNames = Object.entries(SMALLCASE_NAME_TO_PORTFOLIO_CODE)
    .filter(([, code]) => code === portfolioCode)
    .map(([name]) => name);

  const byEmail = new Map<string, ParsedContact>();
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (r[iLatestCycle] !== true) continue;
    if (!targetNames.includes(String(r[iSmallcase]))) continue;
    if (!ACTIVE_CYCLE_STATUSES.has(String(r[iCycleStatus]))) continue;

    const email = String(r[iEmail] ?? "").trim();
    const phone = String(r[iContact] ?? "").trim();
    if (!email || !phone) continue;

    const fullName = String(r[iName] ?? "").trim();
    const [firstName, ...rest] = fullName.split(/\s+/).filter(Boolean);
    byEmail.set(email, {
      email,
      firstName: firstName || email.split("@")[0],
      lastName: rest.length ? rest.join(" ") : undefined,
      phone,
    });
  }

  return { contacts: [...byEmail.values()], totalRowsInFile: Math.max(rows.length - 1, 0) };
}

/**
 * Same as parseActiveSubscribersFromWorkbook, but run in a worker thread so this CPU-bound
 * parse (~44s for the real ~227k-row export) doesn't freeze the whole API for every other
 * user while it runs — confirmed via a direct test that even /health stops responding
 * without this.
 */
export function parseActiveSubscribersInWorker(
  buffer: Buffer,
  portfolioCode: PortfolioCode,
): Promise<{ contacts: ParsedContact[]; totalRowsInFile: number }> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../workers/audienceFileParseWorker.js", import.meta.url), {
      workerData: { buffer, portfolioCode },
    });
    worker.once("message", (msg: { ok: true; result: { contacts: ParsedContact[]; totalRowsInFile: number } } | { ok: false; error: string }) => {
      worker.terminate();
      if (msg.ok) resolve(msg.result);
      else reject(new Error(msg.error));
    });
    worker.once("error", (err) => {
      worker.terminate();
      reject(err);
    });
  });
}

export interface ApplyResult {
  clientsCreated: number;
  clientsUpdated: number;
  portfolioLinksCreated: number;
  portfolioLinksRemoved: number;
  zoho: { attempted: number; pushed: number; failed: number; errors: string[] } | null;
}

/** Replaces this portfolio's file-imported audience in our own DB — always runs, no Zoho involved. */
export async function replacePortfolioAudience(portfolioCode: PortfolioCode, contacts: ParsedContact[]): Promise<Omit<ApplyResult, "zoho">> {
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
          lastName: c.lastName,
          email: c.email,
          phone: c.phone,
        })
        .onConflictDoNothing({ target: clients.email })
        .returning();
      client = inserted[0];
      if (client) clientsCreated++;
      else client = (await db.select().from(clients).where(eq(clients.email, c.email)).limit(1))[0];
    } else {
      await db.update(clients).set({ firstName: c.firstName, lastName: c.lastName, phone: c.phone }).where(eq(clients.id, client.id));
      clientsUpdated++;
    }
    if (!client) continue;

    const linked = await db
      .insert(clientPortfolios)
      .values({ clientId: client.id, portfolioCode, portfolioName, sourceListKey: "file-import" })
      .onConflictDoNothing({ target: [clientPortfolios.clientId, clientPortfolios.portfolioCode] })
      .returning();
    if (linked[0]) portfolioLinksCreated++;
  }

  return { clientsCreated, clientsUpdated, portfolioLinksCreated, portfolioLinksRemoved: removed.length };
}

/**
 * Pushes contacts into a real Zoho list with limited concurrency — deliberately conservative
 * (5 at a time) since Zoho's write-API rate limits for this account are unconfirmed; callers
 * should test with a small `contacts` slice before running a full multi-thousand-row batch.
 */
export async function pushContactsToZohoList(
  zohoListKey: string,
  contacts: ParsedContact[],
): Promise<{ attempted: number; pushed: number; failed: number; errors: string[] }> {
  const CONCURRENCY = 5;
  let pushed = 0;
  let failed = 0;
  const errors: string[] = [];

  for (let i = 0; i < contacts.length; i += CONCURRENCY) {
    const batch = contacts.slice(i, i + CONCURRENCY);
    const results = await Promise.allSettled(
      batch.map((c) => subscribeLeadToList(zohoListKey, { email: c.email, firstName: c.firstName, lastName: c.lastName, mobile: c.phone })),
    );
    for (const r of results) {
      if (r.status === "fulfilled") pushed++;
      else {
        failed++;
        if (errors.length < 20) errors.push(r.reason instanceof Error ? r.reason.message : String(r.reason));
      }
    }
  }

  return { attempted: contacts.length, pushed, failed, errors };
}
