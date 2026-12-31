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
 * - Dates: the subscription file uploaded to Business analysis (nia_analyser, the active upload),
 *   which has every paid cycle: "since" is the first subscription, "until" the end of the last paid
 *   cycle (or its grace period, if later). Requested access shows the last request date.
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
export interface ClientStatus {
  kind: BasketState | "none";
  baskets: BasketLine[];
}

const REFRESH_MS = 10 * 60_000;
const MISSING_RETRY_MS = 30_000;
const NONE: ClientStatus = { kind: "none", baskets: [] };

let byPhone = new Map<string, ClientStatus>();
let builtAt = 0;
let builtForUpload: string | null = null;
let building: Promise<void> | null = null;
let lastMissingKick = 0;
let lastUploadCheck = 0;
// Dates per number and basket, kept until another upload is made active (they only change with it).
type Dates = { since: string | null; until: string | null; reqFirst: string | null; reqLast: string | null };
let dateCache = new Map<string, Map<string, Dates>>();
let datesForUpload: string | null = null;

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

async function build(): Promise<void> {
  const t0 = Date.now();
  const uploadId = await activeUploadId();
  const phones = [
    ...new Set(
      (await db.selectDistinct({ phone: waConversations.phone }).from(waConversations)).map((r) => phone10(r.phone)).filter((p) => p.length === 10),
    ),
  ];
  const next = new Map<string, ClientStatus>();
  // One text parameter, split in SQL: drizzle would expand a JS array into one parameter per number.
  const list = phones.join(",");
  if (phones.length) {
    // 1) Status per basket from the client file.
    const statusRows = await db.execute<{ p: string; code: string; status: string }>(sql`
      select right(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), 10) as p, cp.portfolio_code as code, cp.subscription_status as status
      from hub.clients c join hub.client_portfolios cp on cp.client_id = c.id
      where right(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), 10) in (select unnest(string_to_array(${list}, ',')))`);
    const states = new Map<string, Map<string, BasketState>>();
    for (const r of statusRows.rows) {
      const st = stateOf(r.status);
      if (!st) continue;
      let m = states.get(r.p);
      if (!m) states.set(r.p, (m = new Map()));
      const had = m.get(r.code);
      if (!had || rank[st] < rank[had]) m.set(r.code, st);
    }

    // 2) Dates per basket from the uploaded subscription file (paid cycles, and access requests).
    // Reading it scans the whole file, so only numbers not read yet for this upload are looked up.
    if (uploadId !== datesForUpload) {
      dateCache = new Map();
      datesForUpload = uploadId;
    }
    const dates = dateCache;
    const unread = phones.filter((p) => !dates.has(p));
    const unreadList = unread.join(",");
    if (uploadId && unread.length) {
      for (const p of unread) dates.set(p, new Map());
      const d10 = `'^[0-9]{4}-[0-9]{2}-[0-9]{2}'`;
      const dateRows = await db.execute<{ p: string; name: string; since: string | null; until: string | null; req_first: string | null; req_last: string | null }>(sql`
        with v as (
          select right(regexp_replace(coalesce(e->>'Contact', ''), '\D', '', 'g'), 10) as p, trim(coalesce(e->>'Smallcase Name', '')) as name,
                 upper(trim(coalesce(e->>'Plan Amount Payment Status', ''))) = 'SUCCESS' as paid,
                 substring(coalesce(e->>'First Subscription Date', '') from ${sql.raw(d10)}) as first_sub,
                 substring(coalesce(e->>'Subscription Start Date', '') from ${sql.raw(d10)}) as start_d,
                 substring(coalesce(e->>'Cycle End Date', '') from ${sql.raw(d10)}) as end_d,
                 substring(coalesce(e->>'Grace Period End Date', '') from ${sql.raw(d10)}) as grace_d,
                 substring(coalesce(e->>'Last Requested Access Date', '') from ${sql.raw(d10)}) as req_d
          from nia_analyser.upload_data d, json_array_elements(d.rows_json) e
          where d.session_id = ${uploadId}
            -- IN (select unnest(..)) is a hashed lookup; = any(array) would compare every row with every number
            and right(regexp_replace(coalesce(e->>'Contact', ''), '\D', '', 'g'), 10) in (select unnest(string_to_array(${unreadList}, ',')))
        )
        select p, name,
               least(min(first_sub) filter (where paid), min(start_d) filter (where paid)) as since,
               greatest(max(end_d) filter (where paid), max(grace_d) filter (where paid)) as until,
               min(req_d) as req_first, max(req_d) as req_last
        from v group by p, name`);
      for (const r of dateRows.rows) {
        const code = SMALLCASE_NAME_TO_PORTFOLIO_CODE[r.name];
        if (!code) continue;
        let m = dates.get(r.p);
        if (!m) dates.set(r.p, (m = new Map()));
        const had = m.get(code);
        m.set(code, {
          since: earlier(had?.since ?? null, r.since),
          until: later(had?.until ?? null, r.until),
          reqFirst: earlier(had?.reqFirst ?? null, r.req_first),
          reqLast: later(had?.reqLast ?? null, r.req_last),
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
      next.set(p, { kind, baskets });
    }
  }
  byPhone = next;
  builtAt = Date.now();
  builtForUpload = uploadId;
  console.log(`[whatsapp] client status for ${phones.length} numbers in ${Date.now() - t0} ms${uploadId ? "" : " (no uploaded file: no dates)"}`);
}

function rebuild(): void {
  if (building) return;
  building = build()
    .catch((err) => console.warn("[whatsapp] client status: build failed:", err instanceof Error ? err.message : err))
    .finally(() => {
      building = null;
    });
}

/** Called on each inbox load: keeps the answers fresh without making anyone wait. */
function keepFresh(): void {
  if (Date.now() - builtAt > REFRESH_MS) return rebuild();
  // A new upload made active since the last build: rebuild at once (a cheap check, at most once a minute).
  if (Date.now() - lastUploadCheck > 60_000) {
    lastUploadCheck = Date.now();
    void activeUploadId().then((id) => {
      if (id !== builtForUpload) rebuild();
    });
  }
}

/** The client status for these chat numbers (undefined = not known yet; it arrives within a minute). */
export function clientStatusFor(phones: (string | null | undefined)[]): Map<string, ClientStatus | undefined> {
  keepFresh();
  const out = new Map<string, ClientStatus | undefined>();
  let missing = false;
  for (const raw of phones) {
    const p = phone10(raw);
    if (p.length !== 10) {
      out.set(raw ?? "", NONE);
      continue;
    }
    const s = byPhone.get(p);
    if (!s) missing = true;
    out.set(raw ?? "", s);
  }
  if (missing && Date.now() - lastMissingKick > MISSING_RETRY_MS) {
    lastMissingKick = Date.now();
    rebuild();
  }
  return out;
}
