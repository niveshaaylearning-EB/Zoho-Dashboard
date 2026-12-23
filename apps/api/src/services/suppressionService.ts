import * as XLSX from "xlsx";
import { count, desc, eq, or, inArray, max, type SQL } from "drizzle-orm";
import { db, clients, suppressionList } from "@crm/db";

/**
 * The suppression list (Communication > Suppression List): clients who asked us not to contact
 * them, until they are taken off the list. Each entry opts the client out of EMAIL, WHATSAPP or
 * BOTH, whatever the client's status:
 *  - every subscriber export (subscriberExportService): EMAIL -> their email is left blank,
 *    WHATSAPP -> their mobile is left blank, BOTH -> they are left out of the file altogether;
 *  - every send (routes/communications.ts, queue/whatsappWorker.ts) and the basket lists kept in
 *    Zoho (suppressionZoho.ts, audienceFileImportService): no email to EMAIL / BOTH, no WhatsApp to
 *    WHATSAPP / BOTH.
 *
 * A client on file matches an entry by email (case-insensitive) or by mobile number (its last 10
 * digits — numbers on file are mostly "+91" + 10 digits).
 */

export const OPT_OUTS = ["EMAIL", "WHATSAPP", "BOTH"] as const;
export type OptOut = (typeof OPT_OUTS)[number];

export interface SuppressionInput {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  optOut: OptOut;
  note?: string | null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Lower-case email, or null when blank. Throws on something that isn't an email. */
export function normalizeEmail(value: string | null | undefined): string | null {
  const v = String(value ?? "").trim().toLowerCase();
  if (!v) return null;
  if (!EMAIL_RE.test(v)) throw new Error(`"${String(value).trim()}" is not a valid email`);
  return v;
}

/** The last 10 digits of a mobile number, or null when blank. Throws when it has fewer than 10 digits. */
export function normalizePhone(value: string | null | undefined): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 10) throw new Error(`"${raw}" is not a valid mobile number (needs 10 digits)`);
  return digits.slice(-10);
}

/** Last 10 digits of a stored client phone, or null — for matching (never throws). */
function phoneKey(value: string | null | undefined): string | null {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : null;
}

/** Entries holding this email or this mobile number (at least one is given). */
function sameContact(email: string | null, phone: string | null) {
  const conditions: SQL[] = [];
  if (email) conditions.push(eq(suppressionList.email, email));
  if (phone) conditions.push(eq(suppressionList.phone, phone));
  return or(...conditions);
}

export function combineOptOut(a: OptOut | undefined, b: OptOut | undefined): OptOut | undefined {
  if (!a) return b;
  if (!b || a === b) return a;
  return "BOTH";
}

export async function listSuppressions() {
  return db.select().from(suppressionList).orderBy(desc(suppressionList.createdAt));
}

/**
 * Adds an entry, or updates the one already holding this email or mobile (the new choice of
 * channels replaces the old one; a blank name/email/mobile keeps what was there). If the email and
 * the mobile belong to two different entries, they are merged into one.
 */
export async function upsertSuppression(input: SuppressionInput, addedBy: string) {
  const email = normalizeEmail(input.email);
  const phone = normalizePhone(input.phone);
  if (!email && !phone) throw new Error("Give an email or a mobile number");
  const name = String(input.name ?? "").trim() || null;
  const note = String(input.note ?? "").trim() || null;

  return db.transaction(async (tx) => {
    const matches = await tx
      .select()
      .from(suppressionList)
      .where(sameContact(email, phone));
    if (matches.length === 0) {
      const [created] = await tx
        .insert(suppressionList)
        .values({ name, email, phone, optOut: input.optOut, note, addedBy })
        .returning();
      return { entry: created, created: true };
    }
    const [keep, ...others] = matches;
    if (others.length) await tx.delete(suppressionList).where(inArray(suppressionList.id, others.map((o) => o.id)));
    const [updated] = await tx
      .update(suppressionList)
      .set({
        name: name ?? keep.name ?? others.find((o) => o.name)?.name ?? null,
        email: email ?? keep.email ?? others.find((o) => o.email)?.email ?? null,
        phone: phone ?? keep.phone ?? others.find((o) => o.phone)?.phone ?? null,
        optOut: input.optOut,
        note: note ?? keep.note,
        updatedAt: new Date(),
      })
      .where(eq(suppressionList.id, keep.id))
      .returning();
    return { entry: updated, created: false };
  });
}

/** Edits one entry in place (all fields as given). Null when there is no such entry. */
export async function updateSuppression(id: string, input: SuppressionInput) {
  const email = normalizeEmail(input.email);
  const phone = normalizePhone(input.phone);
  if (!email && !phone) throw new Error("Give an email or a mobile number");
  const clash = await db
    .select({ id: suppressionList.id })
    .from(suppressionList)
    .where(sameContact(email, phone));
  if (clash.some((c) => c.id !== id)) throw new Error("Another entry already has this email or mobile number");
  const [updated] = await db
    .update(suppressionList)
    .set({
      name: String(input.name ?? "").trim() || null,
      email,
      phone,
      optOut: input.optOut,
      note: String(input.note ?? "").trim() || null,
      updatedAt: new Date(),
    })
    .where(eq(suppressionList.id, id))
    .returning();
  return updated ?? null;
}

export async function getSuppression(id: string) {
  const [entry] = await db.select().from(suppressionList).where(eq(suppressionList.id, id)).limit(1);
  return entry ?? null;
}

export async function removeSuppression(id: string) {
  const [removed] = await db.delete(suppressionList).where(eq(suppressionList.id, id)).returning();
  return removed ?? null;
}

// ─── Bulk upload ────────────────────────────────────────────────────────────────

function optOutFromCell(value: unknown): OptOut | null {
  const v = String(value ?? "").trim().toLowerCase();
  if (!v) return null;
  const email = /mail/.test(v);
  const whatsapp = /whats|wa\b|mobile|phone|sms/.test(v);
  if (/both|all/.test(v) || (email && whatsapp)) return "BOTH";
  if (email) return "EMAIL";
  if (whatsapp) return "WHATSAPP";
  return null;
}

export interface BulkResult {
  added: number;
  updated: number;
  skipped: { row: number; reason: string }[];
  /** The entries added or changed (for keeping Zoho in step). */
  entries: { id: string; email: string | null; phone: string | null }[];
}

/**
 * Reads an Excel / CSV file of clients (first sheet; columns found by their heading: Name, Email,
 * Mobile / Phone / WhatsApp, and optionally "Opt out" holding email / whatsapp / both) and puts
 * each row on the list. Rows without their own opt-out value use `defaultOptOut`.
 */
export async function bulkUpsertFromFile(buffer: Buffer, defaultOptOut: OptOut, addedBy: string): Promise<BulkResult> {
  const workbook = XLSX.read(buffer, { type: "buffer", cellDates: false });
  const sheet = workbook.Sheets[workbook.SheetNames[0] ?? ""];
  if (!sheet) throw new Error("The file has no sheets");
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: "", raw: false });
  const headerIdx = rows.findIndex((r) => (r as unknown[]).some((c) => /mail|mobile|phone|whats/i.test(String(c))));
  if (headerIdx < 0) throw new Error("Couldn't find an Email or Mobile column in the first sheet");
  const header = (rows[headerIdx] as unknown[]).map((c) => String(c).trim().toLowerCase());
  const col = (re: RegExp, not?: RegExp) => header.findIndex((h) => re.test(h) && !(not && not.test(h)));
  const iOpt = col(/opt|channel|suppress/);
  const iEmail = col(/mail/, /opt|channel/);
  const iPhone = col(/mobile|phone|whats|contact/, /opt|channel/);
  const iName = col(/name/);
  if (iEmail < 0 && iPhone < 0) throw new Error("Couldn't find an Email or Mobile column in the first sheet");

  const result: BulkResult = { added: 0, updated: 0, skipped: [], entries: [] };
  const body = rows.slice(headerIdx + 1);
  if (body.length > 20000) throw new Error("Up to 20,000 rows per file, please");
  for (let i = 0; i < body.length; i++) {
    const r = body[i] as unknown[];
    const rowNo = headerIdx + 2 + i;
    const get = (idx: number) => (idx >= 0 ? String(r[idx] ?? "").trim() : "");
    if (!get(iEmail) && !get(iPhone) && !get(iName)) continue; // blank line
    try {
      const optOut = (iOpt >= 0 ? optOutFromCell(r[iOpt]) : null) ?? defaultOptOut;
      const { created, entry } = await upsertSuppression({ name: get(iName), email: get(iEmail), phone: get(iPhone), optOut }, addedBy);
      if (created) result.added++;
      else result.updated++;
      if (entry) result.entries.push({ id: entry.id, email: entry.email, phone: entry.phone });
    } catch (err) {
      result.skipped.push({ row: rowNo, reason: err instanceof Error ? err.message : "Couldn't add this row" });
    }
  }
  return result;
}

// ─── Applying it ──────────────────────────────────────────────────────────────

export interface SuppressionMatcher {
  size: number;
  /** What this contact is opted out of, if anything. */
  optOutFor(email: string | null | undefined, phone: string | null | undefined): OptOut | undefined;
}

export async function loadSuppressionMatcher(): Promise<SuppressionMatcher> {
  const entries = await db
    .select({ email: suppressionList.email, phone: suppressionList.phone, optOut: suppressionList.optOut })
    .from(suppressionList);
  const byEmail = new Map<string, OptOut>();
  const byPhone = new Map<string, OptOut>();
  for (const e of entries) {
    const opt = e.optOut as OptOut;
    if (e.email) byEmail.set(e.email, combineOptOut(byEmail.get(e.email), opt)!);
    if (e.phone) byPhone.set(e.phone, combineOptOut(byPhone.get(e.phone), opt)!);
  }
  return {
    size: entries.length,
    optOutFor(email, phone) {
      if (!entries.length) return undefined;
      const e = email ? byEmail.get(email.trim().toLowerCase()) : undefined;
      const pk = phoneKey(phone);
      const p = pk ? byPhone.get(pk) : undefined;
      return combineOptOut(e, p);
    },
  };
}

// ─── Per person ───────────────────────────────────────────────────────────────

export interface ContactBlocker {
  size: number;
  /**
   * What the person behind this email / mobile is opted out of. Counts every client record of
   * theirs (same PAN): an entry for one of their emails or mobiles covers all of them.
   */
  optOutFor(email: string | null | undefined, phone?: string | null): OptOut | undefined;
  blocksEmail(email: string | null | undefined, phone?: string | null): boolean;
  blocksWhatsApp(email: string | null | undefined, phone?: string | null): boolean;
  /** Every client email whose person is on the list, with what they're opted out of. */
  clientEmails: ReadonlyMap<string, OptOut>;
}

const NOBODY: ContactBlocker = {
  size: 0,
  optOutFor: () => undefined,
  blocksEmail: () => false,
  blocksWhatsApp: () => false,
  clientEmails: new Map(),
};

async function buildContactBlocker(): Promise<ContactBlocker> {
  const matcher = await loadSuppressionMatcher();
  if (matcher.size === 0) return NOBODY;
  const everyone = await db.select({ email: clients.email, phone: clients.phone, pan: clients.pan }).from(clients);
  // A person: their PAN, else their email (records with neither can only match directly).
  const personOf = (c: { email: string | null; pan: string | null }) =>
    c.pan ? `pan:${c.pan}` : c.email ? `email:${c.email.trim().toLowerCase()}` : null;
  const byPerson = new Map<string, OptOut>();
  for (const c of everyone) {
    const optOut = matcher.optOutFor(c.email, c.phone);
    const key = personOf(c);
    if (optOut && key) byPerson.set(key, combineOptOut(byPerson.get(key), optOut)!);
  }
  const clientEmails = new Map<string, OptOut>();
  for (const c of everyone) {
    const key = personOf(c);
    const optOut = key ? byPerson.get(key) : undefined;
    if (optOut && c.email) {
      const e = c.email.trim().toLowerCase();
      clientEmails.set(e, combineOptOut(clientEmails.get(e), optOut)!);
    }
  }
  const optOutFor = (email: string | null | undefined, phone?: string | null) =>
    combineOptOut(matcher.optOutFor(email, phone), email ? clientEmails.get(email.trim().toLowerCase()) : undefined);
  return {
    size: matcher.size,
    optOutFor,
    blocksEmail: (email, phone) => {
      const o = optOutFor(email, phone);
      return o === "EMAIL" || o === "BOTH";
    },
    blocksWhatsApp: (email, phone) => {
      const o = optOutFor(email, phone);
      return o === "WHATSAPP" || o === "BOTH";
    },
    clientEmails,
  };
}

// The blocker is rebuilt whenever the list changes (its row count / latest edit), and at least
// every 2 minutes so new client records are picked up; between those, sends reuse it.
let cachedBlocker: { at: number; stamp: string; value: Promise<ContactBlocker> } | null = null;
const BLOCKER_MAX_AGE_MS = 2 * 60 * 1000;

export async function loadContactBlocker(): Promise<ContactBlocker> {
  const [row] = await db
    .select({ n: count(), last: max(suppressionList.updatedAt) })
    .from(suppressionList);
  const stamp = `${row?.n ?? 0}|${row?.last ? new Date(row.last).getTime() : 0}`;
  if (cachedBlocker && cachedBlocker.stamp === stamp && Date.now() - cachedBlocker.at < BLOCKER_MAX_AGE_MS) {
    return cachedBlocker.value;
  }
  const value = buildContactBlocker();
  cachedBlocker = { at: Date.now(), stamp, value };
  value.catch(() => {
    if (cachedBlocker?.value === value) cachedBlocker = null;
  });
  return value;
}
