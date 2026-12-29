import { eq, inArray, sql } from "drizzle-orm";
import { db, appSettings, clients, clientPortfolios, suppressionList } from "@crm/db";
import { PORTFOLIOS, type PortfolioCode } from "@crm/shared";
import { CANONICAL_ZOHO_LISTS } from "../config/canonicalZohoLists.js";
import { ACTIVE_CYCLE_STATUSES } from "../config/smallcaseNameMap.js";
import { getAllActiveLeads, getLeads, type Lead } from "../integrations/zoho/leadsClient.js";
import { createListWithLeads } from "../integrations/zoho/listsClient.js";
import { subscribeLeadToList, unsubscribeLeadFromList, type SubscribeLead } from "../integrations/zoho/subscribeClient.js";
import { HttpError } from "../lib/asyncHandler.js";
import { loadContactBlocker, type ContactBlocker, type OptOut } from "./suppressionService.js";

/**
 * Keeps Zoho in step with the suppression list (suppressionService).
 *
 * A Zoho email campaign always goes to a whole list and the API has no way to leave people out, so
 * the only way to keep someone from getting a basket's emails is to keep them off that basket's
 * Zoho list (chosen by the user, 2026-12-23: unsubscribe them automatically):
 *  - EMAIL / BOTH: their emails are unsubscribed from every basket list they're on.
 *  - EMAIL only still allows WhatsApp — but Zoho only sends a journey's WhatsApp to people on the
 *    list it's given. So they're put on one private list of their own, "WhatsApp only", which no
 *    campaign ever goes to, and a basket's WhatsApp send reaches them through it.
 *  - Taken off the suppression list, or changed to WhatsApp only: they're put back on the basket
 *    lists they're active in (and off the "WhatsApp only" list). Zoho may refuse that for someone it
 *    has unsubscribed (it wants the person's own consent) — the outcome is shown on the page.
 * WHATSAPP only stays on the basket lists (they still get email); their WhatsApp is held back at
 * send time.
 *
 * Changes are applied in the background, one run at a time, within Zoho's API limits (500 calls
 * per 5 minutes per API, or a 30-minute block), and each entry shows how it went (zoho_status /
 * zoho_note). Sending never relies on this alone: before a basket email campaign is scheduled its
 * list is read again and anyone opted out of email is taken off first, and WhatsApp sends filter
 * everyone at send time.
 */

const CONCURRENCY = 5;
const WHATSAPP_ONLY_LIST_SETTING = "suppression.whatsapp_only_list_key";
const WHATSAPP_ONLY_LIST_NAME = "Suppression list - WhatsApp only - never email";

// ─── Zoho's API limits ──────────────────────────────────────────────────────────

const WINDOW_MS = 5 * 60 * 1000;
// Zoho allows 500 calls per 5 minutes per API; leave room for the rest of the app.
const MAX_PER_WINDOW = 350;
const callTimes = new Map<string, number[]>();
const waiting: { api: string; urgent: boolean; resolve: () => void }[] = [];
let pumpTimer: NodeJS.Timeout | null = null;

function pump() {
  if (pumpTimer) clearTimeout(pumpTimer);
  pumpTimer = null;
  const now = Date.now();
  // Sends first (urgent), otherwise in the order asked.
  waiting.sort((a, b) => Number(b.urgent) - Number(a.urgent));
  let nextAt = Infinity;
  for (let i = 0; i < waiting.length; ) {
    const w = waiting[i]!;
    const times = (callTimes.get(w.api) ?? []).filter((t) => now - t < WINDOW_MS);
    callTimes.set(w.api, times);
    if (times.length < MAX_PER_WINDOW) {
      times.push(now);
      waiting.splice(i, 1);
      w.resolve();
    } else {
      nextAt = Math.min(nextAt, times[0]! + WINDOW_MS);
      i++;
    }
  }
  if (waiting.length && nextAt < Infinity) pumpTimer = setTimeout(pump, Math.max(50, nextAt - now + 50));
}

/** Waits for a free call to this Zoho API. */
function zohoSlot(api: "getleads" | "listsubscribe" | "listunsubscribe", urgent = false): Promise<void> {
  return new Promise((resolve) => {
    waiting.push({ api, urgent, resolve });
    pump();
  });
}

const unsubscribe = async (listKey: string, email: string, urgent = false) => {
  await zohoSlot("listunsubscribe", urgent);
  await unsubscribeLeadFromList(listKey, email);
};
const subscribe = async (listKey: string, lead: SubscribeLead) => {
  await zohoSlot("listsubscribe");
  await subscribeLeadToList(listKey, lead);
};
/** Everyone on a list (paged; the single-call reader if paging fails). */
async function readList(listKey: string, urgent = false): Promise<Lead[]> {
  try {
    return await getAllActiveLeads(listKey, () => zohoSlot("getleads", urgent));
  } catch {
    await zohoSlot("getleads", urgent);
    return getLeads(listKey);
  }
}

// ─── Small helpers ──────────────────────────────────────────────────────────────

async function eachLimited<T>(items: T[], fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const run = async () => {
    while (next < items.length) await fn(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, run));
}

const lower = (e: string | null | undefined) => String(e ?? "").trim().toLowerCase();
type Before = OptOut | undefined | "UNKNOWN";
const isOff = (o: Before) => o === "EMAIL" || o === "BOTH" || o === "UNKNOWN";
const isWhatsAppOnly = (o: Before) => o === "EMAIL" || o === "UNKNOWN";
const sqlIn = (column: unknown, values: string[]) => sql`${column} in (${sql.join(values.map((v) => sql`${v}`), sql`, `)})`;

// ─── Who is on each basket list (read at most every 15 minutes) ────────────────────

const MEMBERS_MAX_AGE_MS = 15 * 60 * 1000;
const members = new Map<string, { at: number; emails: Set<string> }>();

async function membersOf(listKey: string): Promise<Set<string>> {
  const hit = members.get(listKey);
  if (hit && Date.now() - hit.at < MEMBERS_MAX_AGE_MS) return hit.emails;
  const emails = new Set((await readList(listKey)).map((l) => lower(l.email)));
  members.set(listKey, { at: Date.now(), emails });
  return emails;
}

// ─── The "WhatsApp only" list ─────────────────────────────────────────────────────

export async function getWhatsAppOnlyListKey(): Promise<string | null> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, WHATSAPP_ONLY_LIST_SETTING)).limit(1);
  return typeof row?.value === "string" ? row.value : null;
}

let creatingList: Promise<string> | null = null;

/** The list's key, creating it (seeded with `firstEmail`) the first time it's needed. */
async function ensureWhatsAppOnlyList(firstEmail: string): Promise<string> {
  const existing = await getWhatsAppOnlyListKey();
  if (existing) return existing;
  creatingList ??= (async () => {
    try {
      const key = await createListWithLeads(WHATSAPP_ONLY_LIST_NAME, [firstEmail]);
      await db
        .insert(appSettings)
        .values({ key: WHATSAPP_ONLY_LIST_SETTING, value: key })
        .onConflictDoNothing({ target: appSettings.key });
      return (await getWhatsAppOnlyListKey()) ?? key;
    } finally {
      creatingList = null;
    }
  })();
  return creatingList;
}

// ─── Who an entry covers ────────────────────────────────────────────────────────

export interface Contact {
  email: string | null;
  phone: string | null;
}

/**
 * Every email behind these contacts, with a mobile for each where known: the contacts' own emails,
 * client records holding one of the emails or mobiles, and every other record of the same people
 * (same PAN).
 */
async function emailsCovering(contacts: Contact[]): Promise<Map<string, string | null>> {
  const emails = [...new Set(contacts.map((c) => lower(c.email)).filter(Boolean))];
  const phones = [
    ...new Set(
      contacts
        .map((c) => String(c.phone ?? "").replace(/\D/g, ""))
        .filter((p) => p.length >= 10)
        .map((p) => p.slice(-10)),
    ),
  ];
  const out = new Map<string, string | null>();
  for (const c of contacts) if (c.email) out.set(lower(c.email), c.phone ?? null);
  if (!emails.length && !phones.length) return out;

  const phoneKey = sql`right(regexp_replace(coalesce(${clients.phone}, ''), '[^0-9]', '', 'g'), 10)`;
  const direct = await db
    .select({ email: clients.email, phone: clients.phone, pan: clients.pan })
    .from(clients)
    .where(sql`${emails.length ? sqlIn(sql`lower(${clients.email})`, emails) : sql`false`} or ${phones.length ? sqlIn(phoneKey, phones) : sql`false`}`);
  const pans = [...new Set(direct.map((c) => c.pan).filter((p): p is string => !!p))];
  const samePerson = pans.length
    ? await db.select({ email: clients.email, phone: clients.phone }).from(clients).where(inArray(clients.pan, pans))
    : [];
  for (const c of [...direct, ...samePerson]) {
    if (!c.email) continue;
    const e = lower(c.email);
    if (!out.has(e) || (!out.get(e) && c.phone)) out.set(e, c.phone ?? null);
  }
  return out;
}

type ActiveBasket = { code: PortfolioCode; firstName: string; phone: string | null };

/** The baskets each email is an active subscriber of (the same rule as the push to Zoho). */
async function activeBasketsOf(emails: string[]): Promise<Map<string, ActiveBasket[]>> {
  const out = new Map<string, ActiveBasket[]>();
  if (!emails.length) return out;
  const rows = await db
    .select({
      email: clients.email,
      firstName: clients.firstName,
      phone: clients.phone,
      code: clientPortfolios.portfolioCode,
      status: clientPortfolios.subscriptionStatus,
    })
    .from(clients)
    .innerJoin(clientPortfolios, eq(clientPortfolios.clientId, clients.id))
    .where(sqlIn(sql`lower(${clients.email})`, emails));
  for (const r of rows) {
    if (!r.email || !ACTIVE_CYCLE_STATUSES.has(r.status ?? "") || !CANONICAL_ZOHO_LISTS[r.code as PortfolioCode]) continue;
    const e = lower(r.email);
    const list = out.get(e) ?? [];
    if (!list.some((b) => b.code === r.code)) list.push({ code: r.code as PortfolioCode, firstName: r.firstName, phone: r.phone });
    out.set(e, list);
  }
  return out;
}

// ─── Applying a change ───────────────────────────────────────────────────────────

interface RunResult {
  removedFromBaskets: number;
  putBackOnBaskets: number;
  whatsAppOnlyAdded: number;
  whatsAppOnlyRemoved: number;
  failures: string[];
}

const basketName = (code: PortfolioCode) => PORTFOLIOS.find((p) => p.code === code)?.name ?? code;

/**
 * Moves each email in Zoho from what it was opted out of (`before`) to what it is now (`after`).
 * "UNKNOWN" (a retry) applies everything the current state needs.
 */
async function applyTransitions(items: { email: string; phone: string | null; before: Before; after: OptOut | undefined }[]): Promise<RunResult> {
  const result: RunResult = { removedFromBaskets: 0, putBackOnBaskets: 0, whatsAppOnlyAdded: 0, whatsAppOnlyRemoved: 0, failures: [] };
  const work = items.filter((i) => isOff(i.after) || isWhatsAppOnly(i.after) || isOff(i.before) || isWhatsAppOnly(i.before));
  if (!work.length) return result;
  const fail = (what: string, err: unknown) => {
    result.failures.push(`${what}: ${err instanceof Error ? err.message : String(err)}`);
  };
  const active = await activeBasketsOf(work.map((i) => i.email));

  // 1. Off the basket lists: every list Zoho shows them on, and every basket we have them active in.
  const goingOff = work.filter((i) => isOff(i.after));
  const unsubscribes: { listKey: string; code: PortfolioCode; email: string; onZoho: boolean }[] = [];
  if (goingOff.length) {
    for (const p of PORTFOLIOS) {
      const listKey = CANONICAL_ZOHO_LISTS[p.code];
      let onList: Set<string> | null = null;
      try {
        onList = await membersOf(listKey);
      } catch (err) {
        fail(`reading the ${p.name} list`, err);
      }
      for (const i of goingOff) {
        const onZoho = onList?.has(i.email) ?? false;
        const activeHere = active.get(i.email)?.some((b) => b.code === p.code) ?? false;
        // List unreadable: try everyone who could be on it.
        if (onZoho || activeHere || !onList) unsubscribes.push({ listKey, code: p.code, email: i.email, onZoho });
      }
    }
  }
  await eachLimited(unsubscribes, async (u) => {
    try {
      await unsubscribe(u.listKey, u.email);
      members.get(u.listKey)?.emails.delete(u.email);
      result.removedFromBaskets++;
    } catch (err) {
      // Not on Zoho's copy of the list: there was nothing to take them off.
      if (u.onZoho) fail(`${u.email} off ${basketName(u.code)}`, err);
    }
  });

  // 2. Back on the basket lists they're active in.
  const putBack = work.filter((i) => isOff(i.before) && !isOff(i.after)).flatMap((i) => (active.get(i.email) ?? []).map((b) => ({ i, b })));
  await eachLimited(putBack, async ({ i, b }) => {
    try {
      await subscribe(CANONICAL_ZOHO_LISTS[b.code], {
        email: i.email,
        firstName: b.firstName,
        // WhatsApp only: no mobile from us.
        mobile: i.after === "WHATSAPP" ? undefined : (b.phone ?? undefined),
      });
      members.get(CANONICAL_ZOHO_LISTS[b.code])?.emails.add(i.email);
      result.putBackOnBaskets++;
    } catch (err) {
      fail(`${i.email} back on ${basketName(b.code)}`, err);
    }
  });

  // 3. The "WhatsApp only" list.
  const toWhatsAppOnly = work.filter((i) => i.after === "EMAIL");
  if (toWhatsAppOnly.length) {
    let listKey: string | null = null;
    try {
      listKey = await ensureWhatsAppOnlyList(toWhatsAppOnly[0]!.email);
    } catch (err) {
      fail("creating the WhatsApp-only list", err);
    }
    if (listKey) {
      await eachLimited(toWhatsAppOnly, async (i) => {
        try {
          const basket = active.get(i.email)?.[0];
          await subscribe(listKey!, { email: i.email, firstName: basket?.firstName, mobile: (basket?.phone ?? i.phone) ?? undefined });
          result.whatsAppOnlyAdded++;
        } catch (err) {
          fail(`${i.email} on the WhatsApp-only list`, err);
        }
      });
    }
  }
  const offWhatsAppOnly = work.filter((i) => isWhatsAppOnly(i.before) && i.after !== "EMAIL");
  const waListKey = offWhatsAppOnly.length ? await getWhatsAppOnlyListKey() : null;
  if (waListKey) {
    await eachLimited(offWhatsAppOnly, async (i) => {
      try {
        await unsubscribe(waListKey, i.email);
        result.whatsAppOnlyRemoved++;
      } catch (err) {
        if (i.before !== "UNKNOWN") fail(`${i.email} off the WhatsApp-only list`, err);
      }
    });
  }
  return result;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function describe(r: RunResult): string {
  const parts: string[] = [];
  if (r.removedFromBaskets) parts.push(`unsubscribed from ${plural(r.removedFromBaskets, "basket list")}`);
  if (r.putBackOnBaskets) parts.push(`put back on ${plural(r.putBackOnBaskets, "basket list")}`);
  if (r.whatsAppOnlyAdded) parts.push("added to the WhatsApp-only list");
  if (r.whatsAppOnlyRemoved) parts.push("taken off the WhatsApp-only list");
  if (r.failures.length) parts.push(`${plural(r.failures.length, "step")} failed — ${r.failures.slice(0, 3).join("; ")}`);
  if (!parts.length) return "Nothing to change in Zoho";
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// ─── Queue and recent outcomes ─────────────────────────────────────────────────────

let chain: Promise<unknown> = Promise.resolve();

/** Runs Zoho updates one at a time, in the order they were asked for. */
function enqueue(task: () => Promise<void>): Promise<void> {
  const run = chain.then(task, task);
  chain = run.catch(() => {});
  return run;
}

export interface ZohoOutcome {
  at: string;
  what: string;
  status: "DONE" | "FAILED";
  note: string;
}
const recent: ZohoOutcome[] = [];
/** The last few Zoho updates (newest first) — the only record for removed entries. */
export const recentZohoOutcomes = (): ZohoOutcome[] => [...recent];
let pendingRuns = 0;
export const pendingZohoRuns = () => pendingRuns;

export interface SuppressionChange {
  /** What happened, for the page ("Removed Asha Patel", "Bulk upload: 40 rows"). */
  what: string;
  /** The list as it was just before the change (loadContactBlocker()), or UNKNOWN for a retry. */
  before: ContactBlocker | "UNKNOWN";
  /** The emails / mobiles the change touched: the entry as it was and as it is now. */
  contacts: Contact[];
  /** Entries to stamp with how it went (none for a removed entry). */
  entryIds: string[];
}

/**
 * Marks the entries PENDING now and brings Zoho in step in the background. Resolves as soon as the
 * entries are marked, so the page gets its answer at once; the Zoho run (which reads every basket
 * list and can take a minute) is not waited for. Its outcome is written to the entries and the log.
 */
export async function syncSuppressionChange(change: SuppressionChange): Promise<void> {
  if (change.entryIds.length) {
    await db
      .update(suppressionList)
      .set({ zohoStatus: "PENDING", zohoNote: "Updating Zoho…" })
      .where(inArray(suppressionList.id, change.entryIds));
  }
  pendingRuns++;
  // Not returned: an async function that returns a promise is settled only when that promise is,
  // which made every Suppression List change wait for the whole Zoho run.
  void enqueue(async () => {
    let status: "DONE" | "FAILED" = "DONE";
    let note: string;
    try {
      const after = await loadContactBlocker();
      const emails = await emailsCovering(change.contacts);
      const items = [...emails.entries()].map(([email, phone]) => ({
        email,
        phone,
        before: change.before === "UNKNOWN" ? ("UNKNOWN" as const) : change.before.optOutFor(email, phone),
        after: after.optOutFor(email, phone),
      }));
      const r = await applyTransitions(items);
      if (r.failures.length) status = "FAILED";
      note = describe(r);
    } catch (err) {
      status = "FAILED";
      note = `Couldn't update Zoho: ${err instanceof Error ? err.message : String(err)}`;
    }
    pendingRuns--;
    console[status === "DONE" ? "log" : "error"](`[suppression] ${change.what}: ${note}`);
    recent.unshift({ at: new Date().toISOString(), what: change.what, status, note });
    recent.length = Math.min(recent.length, 20);
    if (change.entryIds.length) {
      await db
        .update(suppressionList)
        .set({ zohoStatus: status, zohoNote: note.slice(0, 1000), zohoSyncedAt: new Date() })
        .where(inArray(suppressionList.id, change.entryIds))
        .catch((err) => console.error("[suppression] couldn't record the Zoho outcome:", err));
    }
  });
}

// ─── At send time ───────────────────────────────────────────────────────────────

/**
 * Before a basket email campaign is scheduled: reads the basket's Zoho list again and unsubscribes
 * anyone opted out of email. Refuses (throws) if any of them couldn't be taken off, so nothing is
 * scheduled while someone who asked not to be emailed is still on the list.
 */
export async function clearEmailOptOutsFromList(listKey: string): Promise<{ removed: number }> {
  const blocker = await loadContactBlocker();
  if (blocker.size === 0) return { removed: 0 };
  let leads: Lead[];
  try {
    leads = await readList(listKey, true);
  } catch (err) {
    throw new HttpError(
      502,
      `Couldn't read this basket's Zoho list to check it against the Suppression List, so nothing was scheduled (${err instanceof Error ? err.message : String(err)}). Try again in a minute.`,
    );
  }
  members.set(listKey, { at: Date.now(), emails: new Set(leads.map((l) => lower(l.email))) });
  const blocked = leads.filter((l) => blocker.blocksEmail(l.email, l.phone));
  const failed: string[] = [];
  await eachLimited(blocked, async (l) => {
    try {
      await unsubscribe(listKey, l.email, true);
      members.get(listKey)?.emails.delete(lower(l.email));
    } catch {
      failed.push(l.email);
    }
  });
  if (failed.length) {
    throw new HttpError(
      502,
      `${plural(failed.length, "client")} on the Suppression List (email) ${failed.length === 1 ? "is" : "are"} still on this basket's Zoho list and couldn't be taken off, so nothing was scheduled. Try again in a minute.`,
    );
  }
  return { removed: blocked.length };
}

export interface WhatsAppPlan {
  /** Through the basket's own list. */
  basketEmails: string[];
  /** Opted out of email only, reached through the "WhatsApp only" list. */
  whatsAppOnlyEmails: string[];
  whatsAppOnlyListKey: string | null;
  /** Left out: opted out of WhatsApp. */
  suppressed: number;
}

/** Who a basket's WhatsApp goes to, the suppression list applied. */
export async function planBasketWhatsApp(portfolioCode: PortfolioCode, leads: Lead[]): Promise<WhatsAppPlan> {
  const blocker = await loadContactBlocker();
  if (blocker.size === 0) {
    return { basketEmails: leads.map((l) => l.email).filter(Boolean), whatsAppOnlyEmails: [], whatsAppOnlyListKey: null, suppressed: 0 };
  }
  const basketEmails: string[] = [];
  const whatsAppOnly = new Set<string>();
  let suppressed = 0;
  for (const l of leads) {
    if (!l.email) continue;
    const o = blocker.optOutFor(l.email, l.phone);
    if (!o) basketEmails.push(l.email);
    else if (o === "EMAIL") whatsAppOnly.add(lower(l.email));
    else suppressed++;
  }
  // Opted out of email only: no longer on the basket list, but still this basket's subscribers.
  const emailOnly = [...blocker.clientEmails.entries()].filter(([, o]) => o === "EMAIL").map(([e]) => e);
  if (emailOnly.length) {
    const active = await activeBasketsOf(emailOnly);
    for (const [e, baskets] of active) if (baskets.some((b) => b.code === portfolioCode)) whatsAppOnly.add(e);
  }
  const whatsAppOnlyListKey = whatsAppOnly.size ? await getWhatsAppOnlyListKey() : null;
  return {
    basketEmails,
    whatsAppOnlyEmails: whatsAppOnlyListKey ? [...whatsAppOnly] : [],
    whatsAppOnlyListKey,
    suppressed,
  };
}

/** These lead emails without anyone opted out of WhatsApp (checked again just before sending). */
export async function withoutWhatsAppOptOuts(emails: string[]): Promise<{ allowed: string[]; suppressed: string[] }> {
  const blocker = await loadContactBlocker();
  if (blocker.size === 0) return { allowed: emails, suppressed: [] };
  const allowed: string[] = [];
  const suppressed: string[] = [];
  for (const e of emails) (blocker.blocksWhatsApp(e) ? suppressed : allowed).push(e);
  return { allowed, suppressed };
}

/** For the push to Zoho after a subscriber upload: who goes where. */
export async function loadPushRules(): Promise<{
  blocker: ContactBlocker;
  whatsAppOnlyListKey: string | null;
}> {
  const blocker = await loadContactBlocker();
  return { blocker, whatsAppOnlyListKey: blocker.size ? await getWhatsAppOnlyListKey() : null };
}
