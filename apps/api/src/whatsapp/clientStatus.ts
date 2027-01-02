import { sql } from "drizzle-orm";
import { db, waConversations } from "@crm/db";
import { portfolioCodeToName, type PortfolioCode } from "@crm/shared";
import { ACTIVE_CYCLE_STATUSES, SMALLCASE_NAME_TO_PORTFOLIO_CODE } from "../config/smallcaseNameMap.js";

/**
 * Who a WhatsApp chat's number is in the client file: active (and in which baskets), a past client
 * (which baskets, and the last day they were active), someone who only requested access, or nobody.
 *
 * - Status per basket: the client file every section uses (hub.client_portfolios), matched on the
 *   last 10 digits of the mobile; across several client records a basket's best status wins.
 * - Dates and payments: the subscription file uploaded to Business analysis (nia_analyser, the
 *   active upload), which has every paid cycle: "since" is the first subscription, "until" the end of
 *   the last paid cycle (or its grace period, if later); requested access shows the last request
 *   date. Payments are "Payment Amount" (what was actually paid, after any offer) of paid cycles, with
 *   "Plan Amount" (the list price) beside the latest one.
 * - Registered email and name: the client records with this mobile.
 *
 * Nothing here runs while a page waits: the answers are kept in memory and rebuilt in the
 * background for every number in the inbox — every 10 minutes, at once when a new upload is made
 * active, and soon after an unknown number appears. Statuses are re-read each time (a quick query);
 * the uploaded file is scanned only for numbers not read yet for the active upload, since scanning
 * it takes several seconds. Until a number is known its chat simply shows no client line.
 */

export type BasketState = "active" | "past" | "requested";
export interface BasketLine {
  basket: string;
  state: BasketState;
  /** YYYY-MM-DD: first subscription (requested: first request we know of). */
  since: string | null;
  /** YYYY-MM-DD: end of the last paid cycle (active: the current cycle's end); requested: last request. */
  until: string | null;
}
export interface LastPayment {
  basket: string;
  /** YYYY-MM-DD: start of the paid cycle. */
  date: string | null;
  /** Rupees actually paid, after any offer. */
  amount: number | null;
  /** The plan's list price. */
  list: number | null;
  /** The plan's length as the file has it, e.g. 6m, 1y. */
  duration: string | null;
}
export interface ClientStatus {
  kind: BasketState | "none";
  baskets: BasketLine[];
  name?: string | null;
  emails?: string[];
  /** Mobiles on file (the Email section's lookup by email address only). */
  phones?: string[];
  /** YYYY-MM-DD: the first paid subscription in any basket. */
  since?: string | null;
  lastPayment?: LastPayment | null;
  /** Rupees actually paid over every paid cycle, and how many paid cycles. */
  totalPaid?: number;
  payments?: number;
}

const REFRESH_MS = 10 * 60_000;
const MISSING_RETRY_MS = 30_000;
// New senders appear as folders are browsed: their lookup waits a little so several pages go in one scan.
const MISSING_RETRY_MS_EMAIL = 15_000;
const NONE: ClientStatus = { kind: "none", baskets: [] };

// Dates per key and basket, kept until another upload is made active (they only change with it).
type Pay = { date: string | null; amount: number | null; list: number | null; duration: string | null };
type Dates = { since: string | null; until: string | null; reqFirst: string | null; reqLast: string | null; paidTotal: number; paidCount: number; last: Pay | null };

/**
 * One lookup: WhatsApp's by mobile (last 10 digits), the Email section's by email address. The same
 * answers and the same rules; only the key differs (how it is read from the client file and from the
 * uploaded subscription file) and which keys are kept up to date.
 */
interface Spec {
  label: string;
  /** SQL: the key of a hub.clients row (alias c). */
  hubKey: string;
  /** SQL: the key of an uploaded-file row (json alias e). */
  fileKey: string;
  /** Every key to keep answers for. */
  keys: () => Promise<string[]>;
  /** The email lookup also shows the mobiles on file. */
  withPhones: boolean;
}
interface Dir {
  spec: Spec;
  answers: Map<string, ClientStatus>;
  builtAt: number;
  builtForUpload: string | null;
  building: Promise<void> | null;
  lastMissingKick: number;
  lastUploadCheck: number;
  dateCache: Map<string, Map<string, Dates>>;
  datesForUpload: string | null;
}
const newDir = (spec: Spec): Dir => ({
  spec,
  answers: new Map(),
  builtAt: 0,
  builtForUpload: null,
  building: null,
  lastMissingKick: 0,
  lastUploadCheck: 0,
  dateCache: new Map(),
  datesForUpload: null,
});

export const phone10 = (raw: string | null | undefined) => (raw ?? "").replace(/\D/g, "").slice(-10);

const rank: Record<BasketState, number> = { active: 0, past: 1, requested: 2 };
function stateOf(status: string): BasketState | null {
  const s = status.toUpperCase();
  if (ACTIVE_CYCLE_STATUSES.has(s)) return "active";
  if (s === "UNSUBSCRIBED" || s === "RENEWED") return "past";
  if (s === "REQUESTED_ACCESS") return "requested";
  return null;
}
const ORDER = Object.values(SMALLCASE_NAME_TO_PORTFOLIO_CODE);
const later = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);
const earlier = (a: string | null, b: string | null) => (!a ? b : !b ? a : a < b ? a : b);

async function activeUploadId(): Promise<string | null> {
  try {
    const r = await db.execute<{ id: string }>(sql`select id from nia_analyser.upload_sessions where is_active order by uploaded_at desc limit 1`);
    return r.rows[0]?.id ?? null;
  } catch {
    return null; // Business analysis isn't set up in this database: statuses still show, without dates
  }
}

async function build(dir: Dir): Promise<void> {
  const t0 = Date.now();
  const { spec } = dir;
  const hubKey = sql.raw(spec.hubKey);
  const fileKey = sql.raw(spec.fileKey);
  const uploadId = await activeUploadId();
  const phones = [...new Set(await spec.keys())];
  const next = new Map<string, ClientStatus>();
  // One text parameter, split in SQL: drizzle would expand a JS array into one parameter per number.
  const list = phones.join(",");
  if (phones.length) {
    // 1) Status per basket from the client file.
    const statusRows = await db.execute<{ p: string; code: string | null; status: string | null; email: string | null; phone: string | null; first: string | null; last: string | null }>(sql`
      select ${hubKey} as p, cp.portfolio_code as code, cp.subscription_status as status,
             c.email, c.phone, c.first_name as first, c.last_name as last
      from hub.clients c left join hub.client_portfolios cp on cp.client_id = c.id
      where ${hubKey} in (select unnest(string_to_array(${list}, ',')))`);
    const states = new Map<string, Map<string, BasketState>>();
    const people = new Map<string, { emails: Set<string>; phones: Set<string>; name: string | null }>();
    for (const r of statusRows.rows) {
      let who = people.get(r.p);
      if (!who) people.set(r.p, (who = { emails: new Set(), phones: new Set(), name: null }));
      if (r.email?.trim()) who.emails.add(r.email.trim().toLowerCase());
      if (phone10(r.phone).length === 10) who.phones.add(phone10(r.phone));
      // The name of a record that holds a basket wins over one that doesn't.
      const name = [r.first, r.last].map((x) => x?.trim()).filter(Boolean).join(" ") || null;
      if (name && (!who.name || r.code)) who.name = name;
      if (!r.code || !r.status) continue;
      const st = stateOf(r.status);
      if (!st) continue;
      let m = states.get(r.p);
      if (!m) states.set(r.p, (m = new Map()));
      const had = m.get(r.code);
      if (!had || rank[st] < rank[had]) m.set(r.code, st);
    }

    // 2) Dates per basket from the uploaded subscription file (paid cycles, and access requests).
    // Reading it scans the whole file, so only numbers not read yet for this upload are looked up.
    if (uploadId !== dir.datesForUpload) {
      dir.dateCache = new Map();
      dir.datesForUpload = uploadId;
    }
    const dates = dir.dateCache;
    const unread = phones.filter((p) => !dates.has(p));
    const unreadList = unread.join(",");
    if (uploadId && unread.length) {
      for (const p of unread) dates.set(p, new Map());
      const d10 = `'^[0-9]{4}-[0-9]{2}-[0-9]{2}'`;
      const money = (col: string) =>
        sql.raw(`(case when regexp_replace(coalesce(e->>'${col}', ''), '[^0-9.]', '', 'g') ~ '^[0-9]+(\\.[0-9]+)?$' then regexp_replace(e->>'${col}', '[^0-9.]', '', 'g')::numeric end)`);
      const dateRows = await db.execute<{
        p: string; name: string; since: string | null; until: string | null; req_first: string | null; req_last: string | null;
        paid_total: string | null; paid_count: number; last_pay: { d: string | null; a: number | null; l: number | null; u: string | null } | null;
      }>(sql`
        with v as (
          select ${fileKey} as p, trim(coalesce(e->>'Smallcase Name', '')) as name,
                 upper(trim(coalesce(e->>'Plan Amount Payment Status', ''))) = 'SUCCESS' as paid,
                 substring(coalesce(e->>'First Subscription Date', '') from ${sql.raw(d10)}) as first_sub,
                 substring(coalesce(e->>'Subscription Start Date', '') from ${sql.raw(d10)}) as start_d,
                 substring(coalesce(e->>'Cycle End Date', '') from ${sql.raw(d10)}) as end_d,
                 substring(coalesce(e->>'Grace Period End Date', '') from ${sql.raw(d10)}) as grace_d,
                 substring(coalesce(e->>'Last Requested Access Date', '') from ${sql.raw(d10)}) as req_d,
                 ${money("Payment Amount")} as pay, ${money("Plan Amount")} as list_price, nullif(trim(coalesce(e->>'Plan Duration', '')), '') as dur
          from nia_analyser.upload_data d, json_array_elements(d.rows_json) e
          where d.session_id = ${uploadId}
            -- IN (select unnest(..)) is a hashed lookup; = any(array) would compare every row with every number
            and ${fileKey} in (select unnest(string_to_array(${unreadList}, ',')))
        )
        select p, name,
               least(min(first_sub) filter (where paid), min(start_d) filter (where paid)) as since,
               greatest(max(end_d) filter (where paid), max(grace_d) filter (where paid)) as until,
               min(req_d) as req_first, max(req_d) as req_last,
               sum(pay) filter (where paid) as paid_total, (count(*) filter (where paid))::int as paid_count,
               (array_agg(json_build_object('d', start_d, 'a', pay, 'l', list_price, 'u', dur) order by start_d desc nulls last) filter (where paid))[1] as last_pay
        from v group by p, name`);
      for (const r of dateRows.rows) {
        const code = SMALLCASE_NAME_TO_PORTFOLIO_CODE[r.name];
        if (!code) continue;
        let m = dates.get(r.p);
        if (!m) dates.set(r.p, (m = new Map()));
        const had = m.get(code);
        const pay: Pay | null = r.last_pay ? { date: r.last_pay.d, amount: r.last_pay.a, list: r.last_pay.l, duration: r.last_pay.u } : null;
        m.set(code, {
          since: earlier(had?.since ?? null, r.since),
          until: later(had?.until ?? null, r.until),
          reqFirst: earlier(had?.reqFirst ?? null, r.req_first),
          reqLast: later(had?.reqLast ?? null, r.req_last),
          paidTotal: (had?.paidTotal ?? 0) + Number(r.paid_total ?? 0),
          paidCount: (had?.paidCount ?? 0) + Number(r.paid_count ?? 0),
          last: !had?.last || (pay?.date ?? "") > (had.last.date ?? "") ? pay ?? had?.last ?? null : had.last,
        });
      }
    }

    for (const p of phones) {
      const m = states.get(p);
      if (!m || m.size === 0) {
        next.set(p, NONE);
        continue;
      }
      const baskets: BasketLine[] = [...m]
        .sort(([a], [b]) => ORDER.indexOf(a as PortfolioCode) - ORDER.indexOf(b as PortfolioCode))
        .map(([code, state]) => {
          const d = dates.get(p)?.get(code);
          return state === "requested"
            ? { basket: portfolioCodeToName(code as PortfolioCode), state, since: d?.reqFirst ?? null, until: d?.reqLast ?? null }
            : { basket: portfolioCodeToName(code as PortfolioCode), state, since: d?.since ?? null, until: d?.until ?? null };
        })
        // Active first, then past (most recently active first), then requested; then the usual basket order.
        .sort((a, b) => rank[a.state] - rank[b.state] || (a.state === "past" ? (b.until ?? "").localeCompare(a.until ?? "") : 0));
      const kind = baskets.reduce<BasketState>((k, b) => (rank[b.state] < rank[k] ? b.state : k), "requested");
      // Across baskets: first paid subscription, latest payment, and everything paid.
      let since: string | null = null;
      let lastPayment: LastPayment | null = null;
      let totalPaid = 0;
      let payments = 0;
      for (const [code, d] of dates.get(p) ?? []) {
        since = earlier(since, d.since);
        totalPaid += d.paidTotal;
        payments += d.paidCount;
        if (d.last && (!lastPayment || (d.last.date ?? "") > (lastPayment.date ?? ""))) lastPayment = { basket: portfolioCodeToName(code as PortfolioCode), ...d.last };
      }
      const who = people.get(p);
      next.set(p, {
        kind, baskets, name: who?.name ?? null, emails: [...(who?.emails ?? [])],
        ...(spec.withPhones ? { phones: [...(who?.phones ?? [])] } : {}),
        since, lastPayment, totalPaid: Math.round(totalPaid * 100) / 100, payments,
      });
    }
  }
  dir.answers = next;
  dir.builtAt = Date.now();
  dir.builtForUpload = uploadId;
  console.log(`[${spec.label}] client status for ${phones.length} ${spec.withPhones ? "addresses" : "numbers"} in ${Date.now() - t0} ms${uploadId ? "" : " (no uploaded file: no dates)"}`);
}

function rebuild(dir: Dir): void {
  if (dir.building) return;
  dir.building = build(dir)
    .catch((err) => console.warn(`[${dir.spec.label}] client status: build failed:`, err instanceof Error ? err.message : err))
    .finally(() => {
      dir.building = null;
    });
}

/** Called on each inbox load: keeps the answers fresh without making anyone wait. */
function keepFresh(dir: Dir): void {
  if (Date.now() - dir.builtAt > REFRESH_MS) return rebuild(dir);
  // A new upload made active since the last build: rebuild at once (a cheap check, at most once a minute).
  if (Date.now() - dir.lastUploadCheck > 60_000) {
    dir.lastUploadCheck = Date.now();
    void activeUploadId().then((id) => {
      if (id !== dir.builtForUpload) rebuild(dir);
    });
  }
}

const byPhone = newDir({
  label: "whatsapp",
  hubKey: "right(regexp_replace(coalesce(c.phone, ''), '\\D', '', 'g'), 10)",
  fileKey: "right(regexp_replace(coalesce(e->>'Contact', ''), '\\D', '', 'g'), 10)",
  keys: async () =>
    (await db.selectDistinct({ phone: waConversations.phone }).from(waConversations)).map((r) => phone10(r.phone)).filter((p) => p.length === 10),
  withPhones: false,
});

// The Email section asks about the addresses it shows; those are the ones kept (the newest 20,000).
const wantedEmails = new Map<string, number>();
const EMAIL_RE = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;
export const normEmail = (raw: string | null | undefined) => {
  const e = (raw ?? "").trim().toLowerCase();
  return EMAIL_RE.test(e) && e.length <= 254 ? e : "";
};
const byEmail = newDir({
  label: "email",
  hubKey: "lower(trim(coalesce(c.email, '')))",
  fileKey: "lower(trim(coalesce(e->>'Email', '')))",
  keys: async () => [...wantedEmails.keys()],
  withPhones: true,
});

/** The client status for these chat numbers (undefined = not known yet; it arrives within a minute). */
export function clientStatusFor(phones: (string | null | undefined)[]): Map<string, ClientStatus | undefined> {
  keepFresh(byPhone);
  const out = new Map<string, ClientStatus | undefined>();
  let missing = false;
  for (const raw of phones) {
    const p = phone10(raw);
    if (p.length !== 10) {
      out.set(raw ?? "", NONE);
      continue;
    }
    const s = byPhone.answers.get(p);
    if (!s) missing = true;
    out.set(raw ?? "", s);
  }
  if (missing && Date.now() - byPhone.lastMissingKick > MISSING_RETRY_MS) {
    byPhone.lastMissingKick = Date.now();
    rebuild(byPhone);
  }
  return out;
}

/** The same for email addresses (the Email section): keyed by the address as given. */
export function clientStatusForEmails(emails: (string | null | undefined)[]): Map<string, ClientStatus | undefined> {
  const now = Date.now();
  const out = new Map<string, ClientStatus | undefined>();
  let missing = false;
  for (const raw of emails) {
    const e = normEmail(raw);
    if (!e) {
      out.set(raw ?? "", NONE);
      continue;
    }
    if (!wantedEmails.has(e)) missing = true;
    wantedEmails.delete(e);
    wantedEmails.set(e, now);
    const s = byEmail.answers.get(e);
    if (!s) missing = true;
    out.set(raw ?? "", s);
  }
  while (wantedEmails.size > 20_000) wantedEmails.delete(wantedEmails.keys().next().value!);
  if (byEmail.builtAt) keepFresh(byEmail);
  if (missing && now - byEmail.lastMissingKick > MISSING_RETRY_MS_EMAIL) {
    byEmail.lastMissingKick = now;
    rebuild(byEmail);
  }
  return out;
}

/**
 * One address, waiting (at most waitMs) for a lookup already under way, for Transfer to Jay: the
 * lead's note should say who the person is. null = still not known when the wait ran out.
 */
export async function clientStatusForEmailSettled(email: string, waitMs = 20_000): Promise<ClientStatus | null> {
  const until = Date.now() + waitMs;
  for (;;) {
    const s = clientStatusForEmails([email]).get(email);
    if (s !== undefined) return s;
    const left = until - Date.now();
    if (left <= 0) return null;
    const pause = new Promise<void>((r) => setTimeout(r, Math.min(left, 1_000)));
    await (byEmail.building ? Promise.race([byEmail.building, pause]) : pause);
  }
}
