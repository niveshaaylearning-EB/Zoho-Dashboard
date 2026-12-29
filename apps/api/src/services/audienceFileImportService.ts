import * as XLSX from "xlsx";
import { Worker } from "node:worker_threads";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db, clients, clientPortfolios } from "@crm/db";
import { PORTFOLIOS, portfolioCodeToName, type PortfolioCode } from "@crm/shared";
import { SMALLCASE_NAME_TO_PORTFOLIO_CODE, ACTIVE_CYCLE_STATUSES } from "../config/smallcaseNameMap.js";
import { CANONICAL_ZOHO_LISTS } from "../config/canonicalZohoLists.js";
import { subscribeLeadToList } from "../integrations/zoho/subscribeClient.js";
import { loadPushRules } from "./suppressionZoho.js";

export interface ParsedContact {
  email: string;
  firstName: string;
  phone: string;
  /** PAN, uppercased — blank when the file has none. The subscriber export dedupes on it. */
  pan: string;
  /** Date of birth as YYYY-MM-DD from the file's DOB column — blank when missing or unreadable. */
  dob: string;
  /** Raw "Cycle Level Status" value from the file (SUBSCRIBED, GRACE PERIOD, UNSUBSCRIBED, etc.) */
  cycleStatus: string;
}

/** "ANKUR" / "ankur" / "Ankur" all normalize to "Ankur". */
function toTitleCase(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

// Leading titles/honorifics skipped so the greeting uses the actual name ("Dr. Mehta" -> "Mehta").
// Beyond the standard English ones, these are the title-like first words actually found in the
// stored client data: Md (Mohammed), Sri/Shri/Shree, Kumari/Km. Compared letters-only, lowercased.
const NAME_TITLES = new Set([
  "dr", "mr", "mrs", "ms", "miss", "mx", "prof",
  "md", "sri", "shri", "shree", "smt", "kumari", "km",
]);

// Letters plus combining marks, so a short Devanagari name like "रा" (consonant + vowel sign)
// isn't mistaken for a single-letter initial.
function lettersOnly(word: string): string {
  return word.replace(/[^\p{L}\p{M}]/gu, "");
}

/**
 * First word of a full name after any leading titles (see NAME_TITLES), title-cased — or
 * "Investor" when there's nothing usable: a blank name, a name that's only titles, or a word
 * that's just a single letter once punctuation is ignored ("A Kumar", "R. Shah") — an initial,
 * not a name to greet someone by. Confirmed with the user directly.
 */
export function toGreetingFirstName(fullName: string | null | undefined): string {
  const words = String(fullName ?? "").trim().split(/\s+/).filter(Boolean);
  const firstWord = words.find((w) => !NAME_TITLES.has(lettersOnly(w).toLowerCase())) ?? "";
  return lettersOnly(firstWord).length > 1 ? toTitleCase(firstWord) : "Investor";
}

/**
 * The file's DOB cell as YYYY-MM-DD, or "" when it's blank or doesn't read as a real birth date.
 * The .xlsx export stores DOB as a date cell, which the raw read gives as an Excel day number
 * (checked on the 25-12-2026 file: 99% date cells, the rest blank); text forms are accepted too:
 * YYYY-MM-DD (with or without a time) and the .csv export's month-first M/D/YY or M/D/YYYY.
 */
export function parseDob(value: unknown): string {
  let y: number, m: number, d: number;
  if (typeof value === "number" && Number.isFinite(value)) {
    // Excel day 25569 is 1970-01-01; whole days only (a time part is dropped).
    const t = new Date((Math.floor(value) - 25569) * 86_400_000);
    [y, m, d] = [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()];
  } else {
    const text = String(value ?? "").trim();
    const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/.exec(text);
    const mdy = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(text);
    if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
    else if (mdy) {
      [m, d, y] = [Number(mdy[1]), Number(mdy[2]), Number(mdy[3])];
      // Two-digit years: 20xx when that is not in the future, otherwise 19xx.
      if (mdy[3].length === 2) y += y > new Date().getUTCFullYear() % 100 ? 1900 : 2000;
    } else return "";
  }
  const check = new Date(Date.UTC(y, m - 1, d));
  const valid =
    check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d &&
    y >= 1900 && check.getTime() <= Date.now();
  return valid ? `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : "";
}

const REQUIRED_COLUMNS = ["smallcase Name", "Cycle Level Status", "Latest Cycle?", "Email", "Contact", "Name"];

/** One subscription-cycle row of the smallcase export, whichever way it was read. */
interface SubRow {
  smallcase: string;
  email: string;
  phone: string;
  name: string;
  pan: string;
  /** As in the source: an Excel day number or a date text (see parseDob). */
  dob: unknown;
  cycleStatus: string;
  latest: boolean;
  cycleNo: number;
  /** Any number that orders start dates (an Excel day number). */
  start: number;
}

/**
 * Every basket's contacts from the export's rows: each client's most recent cycle per basket. The
 * rules are the same however the rows were read (the uploaded file, or the Business analysis data).
 */
function contactsFromSubRows(rows: Iterable<SubRow>): Record<PortfolioCode, ParsedContact[]> {
  const byPortfolioByEmail: Record<string, Map<string, ParsedContact>> = {};
  // Confirmed against the real 05-11-2026 file: clients who have unsubscribed have NO row with
  // "Latest Cycle?" === true — all their rows are false (13,875 of 42,735 clients). Keeping only
  // latest-cycle rows silently dropped every one of them, so "All clients" came out ~28k and
  // "Unsubscribed" was always empty. For a client + basket with no latest-cycle row, fall back to
  // their most recent row (highest Cycle No, then latest Start Date) and keep its status.
  const fallbackByPortfolioByEmail: Record<string, Map<string, { rank: [number, number]; contact: ParsedContact }>> = {};
  for (const p of PORTFOLIOS) {
    byPortfolioByEmail[p.code] = new Map();
    fallbackByPortfolioByEmail[p.code] = new Map();
  }

  for (const r of rows) {
    const portfolioCode = SMALLCASE_NAME_TO_PORTFOLIO_CODE[r.smallcase];
    if (!portfolioCode) continue;

    const email = r.email.trim();
    if (!email) continue;

    const contact: ParsedContact = {
      email,
      firstName: toGreetingFirstName(r.name),
      phone: r.phone.trim(),
      pan: r.pan.trim().toUpperCase(),
      dob: parseDob(r.dob),
      cycleStatus: r.cycleStatus.trim(),
    };

    if (r.latest) {
      byPortfolioByEmail[portfolioCode].set(email, contact);
      continue;
    }

    const rank: [number, number] = [r.cycleNo, r.start];
    const current = fallbackByPortfolioByEmail[portfolioCode].get(email);
    if (!current || rank[0] > current.rank[0] || (rank[0] === current.rank[0] && rank[1] >= current.rank[1])) {
      fallbackByPortfolioByEmail[portfolioCode].set(email, { rank, contact });
    }
  }

  for (const p of PORTFOLIOS) {
    const latest = byPortfolioByEmail[p.code];
    for (const [email, { contact }] of fallbackByPortfolioByEmail[p.code]) {
      if (!latest.has(email)) latest.set(email, contact);
    }
  }

  return Object.fromEntries(Object.entries(byPortfolioByEmail).map(([code, m]) => [code, [...m.values()]])) as Record<
    PortfolioCode,
    ParsedContact[]
  >;
}

/**
 * Parses the real subscription/billing-cycle export (confirmed structure, 2026-08-17 file) into
 * every basket at once — one row per billing cycle per client, so the same person can appear
 * many times; only each client's most recent cycle is kept ("Latest Cycle?" === true, or for
 * clients with no such row — everyone who has unsubscribed — their most recent row). Every
 * status is kept (not just "active" ones) along with the raw status string, so downstream
 * consumers can decide who counts as active (ACTIVE_CYCLE_STATUSES: SUBSCRIBED, GRACE PERIOD,
 * SUBSCRIBED_USER_CANCELLED — confirmed with the user directly) versus who's kept only for the
 * subscriber-status export (REQUESTED_ACCESS, UNSUBSCRIBED, or anything else). Rows missing an
 * email are dropped rather than guessed at; rows missing a phone are kept with a blank phone (the
 * user wants "All clients" to include everyone — 811 REQUESTED_ACCESS clients in the 05-11-2026
 * file had no phone at all). Only the first word of the Name column is
 * kept (title-cased); a blank name or a single-letter first word becomes "Investor" rather than
 * being guessed from the email — see toGreetingFirstName, confirmed with the user directly.
 */
export function parseAllActiveSubscribersFromWorkbook(buffer: Buffer): {
  contactsByPortfolio: Record<PortfolioCode, ParsedContact[]>;
  totalRowsInFile: number;
} {
  // Lean read — measured on the real 40 MB / 210k-row 05-11-2026 file: half the time and half the
  // peak memory (11.6s / 1.2 GB vs 24.4s / 2.4 GB) of a default read, same values. Reading only
  // the one sheet needed, in dense mode, without building formatted-text/number-format/HTML
  // copies of every cell. The default read pushed the worker into endless garbage collection on
  // a machine with little free RAM, leaving the upload stuck on "Reading your file…".
  const sheetNames = XLSX.read(buffer, { type: "buffer", bookSheets: true }).SheetNames;
  const sheetName = sheetNames.includes("FlatFee") ? "FlatFee" : sheetNames[0];
  const wb = XLSX.read(buffer, {
    type: "buffer",
    sheets: [sheetName],
    dense: true,
    cellText: false,
    cellNF: false,
    cellHTML: false,
    cellStyles: false,
  });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: "", raw: true }) as unknown[][];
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
  // Optional — only used to pick the most recent row for clients with no "Latest Cycle?" row.
  const iCycleNo = idx("Cycle No");
  const iStartDate = idx("Start Date");
  // Optional too, so an older file without it still imports (PAN just stays blank).
  const iPan = idx("PAN");
  // Optional as well: date of birth, for the birthday export.
  const iDob = idx("DOB");

  function* subRows(): Generator<SubRow> {
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      yield {
        smallcase: String(r[iSmallcase]),
        email: String(r[iEmail] ?? ""),
        phone: String(r[iContact] ?? ""),
        name: String(r[iName] ?? ""),
        pan: iPan === -1 ? "" : String(r[iPan] ?? ""),
        dob: iDob === -1 ? "" : r[iDob],
        cycleStatus: String(r[iCycleStatus] ?? ""),
        latest: r[iLatestCycle] === true,
        cycleNo: iCycleNo === -1 ? 0 : Number(r[iCycleNo]) || 0,
        start: iStartDate === -1 ? 0 : Number(r[iStartDate]) || 0,
      };
    }
  }
  const contactsByPortfolio = contactsFromSubRows(subRows());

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
      reject(
        (err as NodeJS.ErrnoException).code === "ERR_WORKER_OUT_OF_MEMORY"
          ? new Error("Ran out of memory reading this file — close other programs and try again.")
          : err,
      );
    });
    // Before this, a worker that died without posting a message (e.g. killed) left the request —
    // and the page's "Reading your file…" — waiting forever. Settling twice is a no-op.
    worker.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Reading the file stopped unexpectedly (exit code ${code}) — try again.`));
    });
    const timer = setTimeout(() => {
      reject(new Error("Reading the file took longer than 5 minutes — try again, or close other programs first."));
      worker.terminate();
    }, 5 * 60 * 1000);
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

/** Rows per statement: well under PostgreSQL's 65,535-parameter limit (5 values per row). */
const APPLY_CHUNK = 1000;

/**
 * Replaces one portfolio's file-imported audience in our own DB.
 *
 * Done in batches inside ONE transaction: the database is a remote server (~20 ms a round trip), so
 * the old one-contact-at-a-time loop took most of an hour for a full file; this is a few dozen
 * statements per basket. Being one transaction, nobody ever sees a basket half-replaced, and a
 * failure part-way leaves the previous audience untouched.
 *
 * Same rules as before: a contact's name always comes from the file; a blank phone/PAN/DOB never
 * overwrites one already on file; if an email appears twice, the later row's name and non-blank
 * phone/PAN/DOB win and the first row's status is used for the basket link; a link the client already
 * has to this basket from another source is kept as it is.
 */
export async function replacePortfolioAudience(portfolioCode: PortfolioCode, contacts: ParsedContact[]): Promise<ReplaceResult> {
  const portfolioName = portfolioCodeToName(portfolioCode);

  // One entry per email, folding repeats the way the old row-by-row loop did.
  const byEmail = new Map<string, { firstName: string; phone: string | null; pan: string | null; dob: string | null; cycleStatus: string }>();
  // The old loop counted every repeat of an email as an update (the client existed by then).
  let repeats = 0;
  for (const c of contacts) {
    const prev = byEmail.get(c.email);
    if (prev) repeats++;
    byEmail.set(c.email, {
      firstName: c.firstName,
      phone: c.phone || prev?.phone || null,
      pan: c.pan || prev?.pan || null,
      dob: c.dob || prev?.dob || null,
      cycleStatus: prev ? prev.cycleStatus : c.cycleStatus || "ACTIVE",
    });
  }
  const entries = [...byEmail.entries()];

  return db.transaction(async (tx) => {
    const removed = await tx
      .delete(clientPortfolios)
      .where(and(eq(clientPortfolios.portfolioCode, portfolioCode), isNotNull(clientPortfolios.sourceListKey)))
      .returning({ id: clientPortfolios.id });

    let clientsCreated = 0;
    let clientsUpdated = repeats;
    let portfolioLinksCreated = 0;

    for (let i = 0; i < entries.length; i += APPLY_CHUNK) {
      const chunk = entries.slice(i, i + APPLY_CHUNK);
      const upserted = await tx
        .insert(clients)
        .values(
          chunk.map(([email, v]) => ({
            clientCode: `CL-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
            firstName: v.firstName,
            email,
            phone: v.phone,
            pan: v.pan,
            dob: v.dob,
          })),
        )
        .onConflictDoUpdate({
          target: clients.email,
          set: {
            firstName: sql`excluded.first_name`,
            phone: sql`coalesce(excluded.phone, ${clients.phone})`,
            pan: sql`coalesce(excluded.pan, ${clients.pan})`,
            dob: sql`coalesce(excluded.dob, ${clients.dob})`,
          },
        })
        // xmax = 0 only on a row this statement inserted (an updated row carries this transaction's id).
        .returning({ id: clients.id, email: clients.email, inserted: sql<boolean>`(xmax = 0)` });

      const idByEmail = new Map<string, string>();
      for (const r of upserted) {
        if (r.inserted) clientsCreated++;
        else clientsUpdated++;
        if (r.email) idByEmail.set(r.email, r.id);
      }

      const links = chunk
        .filter(([email]) => idByEmail.has(email))
        .map(([email, v]) => ({
          clientId: idByEmail.get(email)!,
          portfolioCode,
          portfolioName,
          sourceListKey: "file-import",
          subscriptionStatus: v.cycleStatus,
        }));
      if (links.length) {
        const linked = await tx
          .insert(clientPortfolios)
          .values(links)
          .onConflictDoNothing({ target: [clientPortfolios.clientId, clientPortfolios.portfolioCode] })
          .returning({ id: clientPortfolios.id });
        portfolioLinksCreated += linked.length;
      }
    }

    return { clientsCreated, clientsUpdated, portfolioLinksCreated, portfolioLinksRemoved: removed.length };
  });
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
async function pushBasketToZoho(
  zohoListKey: string,
  contacts: ParsedContact[],
  whatsAppOnlyDone: Set<string>,
): Promise<{ pushed: number; failed: number; suppressed: number }> {
  const CONCURRENCY = 5;
  let pushed = 0;
  let failed = 0;
  let suppressed = 0;
  // Suppression List (suppressionZoho.ts): opted out of email -> never put on a basket list (email
  // only: on the "WhatsApp only" list instead). Re-read every 100 contacts so an entry added
  // while this long push runs is honoured too.
  let rules = await loadPushRules();
  let rulesAt = 0;

  for (let i = 0; i < contacts.length; i += CONCURRENCY) {
    if (i - rulesAt >= 100) {
      rules = await loadPushRules();
      rulesAt = i;
    }
    const batch = contacts.slice(i, i + CONCURRENCY);
    const results = await Promise.allSettled(
      batch.map(async (c) => {
        const optOut = rules.blocker.optOutFor(c.email, c.phone);
        if (optOut === "EMAIL" || optOut === "BOTH") {
          suppressed++;
          const key = c.email.trim().toLowerCase();
          if (optOut === "EMAIL" && rules.whatsAppOnlyListKey && !whatsAppOnlyDone.has(key)) {
            whatsAppOnlyDone.add(key);
            await subscribeLeadToList(rules.whatsAppOnlyListKey, { email: c.email, firstName: c.firstName, mobile: c.phone || undefined });
          }
          return "suppressed" as const;
        }
        await subscribeLeadToList(zohoListKey, c);
        return "pushed" as const;
      }),
    );
    for (const r of results) {
      if (r.status === "rejected") failed++;
      else if (r.value === "pushed") pushed++;
    }
  }

  return { pushed, failed, suppressed };
}

/**
 * Fire-and-forget: pushes every basket's contacts into its canonical Zoho list, logging
 * progress to the server console rather than blocking whoever triggered the update. Never
 * throws — a failed basket is logged and the rest continue.
 */
let zohoPushRunning = false;
let zohoPushNext: Record<string, ParsedContact[]> | null = null;

export function pushAllBasketsToZohoInBackground(contactsByPortfolio: Record<string, ParsedContact[]>): void {
  // One push at a time: a file uploaded while a push is still going (Business analysis and Update
  // Clients both start one) waits, and only the latest waiting file is pushed after it.
  if (zohoPushRunning) {
    zohoPushNext = contactsByPortfolio;
    console.log("[audience-file] a Zoho push is still running; the new file's push will start after it.");
    return;
  }
  zohoPushRunning = true;
  void (async () => {
    console.log("[audience-file] starting background Zoho push for all baskets...");
    const whatsAppOnlyDone = new Set<string>();
    for (const p of PORTFOLIOS) {
      // Only active subscribers get pushed to Zoho for real communications — non-active
      // statuses are stored (see replacePortfolioAudience) purely for the subscriber-status
      // export, never sent to.
      const contacts = (contactsByPortfolio[p.code] ?? []).filter((c) => ACTIVE_CYCLE_STATUSES.has(c.cycleStatus));
      const listKey = CANONICAL_ZOHO_LISTS[p.code];
      if (contacts.length === 0) continue;
      const start = Date.now();
      try {
        const { pushed, failed, suppressed } = await pushBasketToZoho(listKey, contacts, whatsAppOnlyDone);
        console.log(
          `[audience-file] ${p.name}: pushed ${pushed}/${contacts.length} to Zoho (${failed} failed${suppressed ? `, ${suppressed} held back by the Suppression List` : ""}) in ${Math.round((Date.now() - start) / 1000)}s`,
        );
      } catch (err) {
        console.error(`[audience-file] ${p.name}: Zoho push failed entirely:`, err);
      }
    }
    console.log("[audience-file] background Zoho push for all baskets finished.");
  })().finally(() => {
    zohoPushRunning = false;
    const next = zohoPushNext;
    zohoPushNext = null;
    if (next) pushAllBasketsToZohoInBackground(next);
  });
}
