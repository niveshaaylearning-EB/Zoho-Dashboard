import * as XLSX from "xlsx";
import { eq, inArray } from "drizzle-orm";
import { db, clients, clientPortfolios } from "@crm/db";
import { PORTFOLIOS, portfolioCodeToName, type PortfolioCode } from "@crm/shared";
import { ACTIVE_CYCLE_STATUSES } from "../config/smallcaseNameMap.js";
import { toGreetingFirstName } from "./audienceFileImportService.js";
import { loadOptOutByPerson, personKey, rawStatusesFor, type SubscriberStatusFilter } from "./subscriberExportService.js";

export interface CampaignExportOptions {
  portfolioCodes: PortfolioCode[];
  statusFilters: SubscriberStatusFilter[];
  /** One row per person, in one basket only (instead of one row per basket they hold). */
  removeDuplicates: boolean;
  /** Only people who hold exactly one basket in the picked statuses, counting every basket on file. */
  onlyOneBasket: boolean;
}

const HEADER = ["First Name", "Email", "Phone", "Basket", "Status"] as const;

/** Lower is kept first: an active basket, then unsubscribed, then requested access, then anything else. */
function statusRank(status: string): number {
  if (ACTIVE_CYCLE_STATUSES.has(status)) return 0;
  if (status === "UNSUBSCRIBED" || status === "RENEWED") return 1;
  if (status === "REQUESTED_ACCESS") return 2;
  return 3;
}

function statusLabel(status: string): string {
  if (ACTIVE_CYCLE_STATUSES.has(status)) return "Active";
  if (status === "UNSUBSCRIBED" || status === "RENEWED") return "Unsubscribed";
  if (status === "REQUESTED_ACCESS") return "Requested access";
  return status;
}

const basketOrder = new Map<string, number>(PORTFOLIOS.map((p, i) => [p.code, i]));
const orderOf = (code: string) => basketOrder.get(code) ?? PORTFOLIOS.length;

/**
 * The Campaign Export: the subscriber export's baskets, statuses, person rule and suppression list,
 * with one row per person per basket and a Basket column — plus two options:
 *
 * - removeDuplicates: someone in several of the picked baskets comes out once, in one basket only:
 *   the one with the best status (active, then unsubscribed, then requested access), and among
 *   equals the first in the usual basket order (Green Energy, TechStack, Trilogy, IPO, Consumer
 *   Trends, Make in India, Mid & Small Cap).
 * - onlyOneBasket: only people who have ever held exactly one basket — counting every basket they
 *   hold now or held in the past (active, unsubscribed or renewed), whatever statuses are ticked —
 *   and only when that basket is one of the picked ones and its status is one of the ticked ones.
 *   Someone active in Green Energy who left Mid & Small Cap has held two baskets and is left out,
 *   whether Active, Unsubscribed or All clients is ticked. Requested access isn't a basket held: it
 *   is ignored for anyone who held a basket, and counts only for someone who never held one.
 *
 * One person is one PAN when we have it, otherwise one email (personKey), as in every export.
 * Returns null when nobody matches.
 */
export async function buildCampaignExportWorkbook(
  opts: CampaignExportOptions,
): Promise<{ buffer: Buffer; count: number } | null> {
  const all = opts.statusFilters.includes("ALL");
  const rows = await db
    .select({
      firstName: clients.firstName,
      email: clients.email,
      phone: clients.phone,
      pan: clients.pan,
      code: clientPortfolios.portfolioCode,
      status: clientPortfolios.subscriptionStatus,
    })
    .from(clients)
    .innerJoin(clientPortfolios, eq(clients.id, clientPortfolios.clientId))
    // Every basket in every status when "only one basket" is on: it counts every basket a person
    // has ever held, whatever statuses are ticked.
    .where(all || opts.onlyOneBasket ? undefined : inArray(clientPortfolios.subscriptionStatus, rawStatusesFor(opts.statusFilters)));

  // Per person, per basket, one row: if the same person (same PAN) is in a basket under two client
  // records, the one with the better status wins, so the email/phone kept is the one they're
  // subscribed under. Only rows in the ticked statuses go into the export.
  type Row = (typeof rows)[number];
  const pickedStatuses = all ? null : new Set(rawStatusesFor(opts.statusFilters));
  const byPerson = new Map<string, Map<string, Row>>();
  // "Only one basket": the baskets each person holds now or held in the past (active, unsubscribed
  // or renewed), in any status, ticked or not. Requested access is interest, not a basket held, so
  // it only counts for someone who never held any basket.
  const held = new Map<string, Set<string>>();
  const requested = new Map<string, Set<string>>();
  for (const r of rows) {
    const key = personKey(r);
    const tally = statusRank(r.status) <= 1 ? held : r.status === "REQUESTED_ACCESS" ? requested : null;
    if (tally) {
      let set = tally.get(key);
      if (!set) tally.set(key, (set = new Set()));
      set.add(r.code);
    }
    // (In one-basket mode every row goes in, so a basket's best status is known; the ticked statuses
    // are applied to that best status below.)
    if (pickedStatuses && !opts.onlyOneBasket && !pickedStatuses.has(r.status)) continue;
    let baskets = byPerson.get(key);
    if (!baskets) byPerson.set(key, (baskets = new Map()));
    const kept = baskets.get(r.code);
    if (!kept || statusRank(r.status) < statusRank(kept.status)) baskets.set(r.code, r);
  }
  const basketCount = (key: string) => held.get(key)?.size || requested.get(key)?.size || 0;

  const picked = new Set<string>(opts.portfolioCodes);
  const optOutByPerson = await loadOptOutByPerson();
  const out: { "First Name": string; Email: string; Phone: string; Basket: string; Status: string; order: number }[] = [];

  for (const [key, baskets] of byPerson) {
    if (opts.onlyOneBasket && basketCount(key) !== 1) continue;
    let chosen = [...baskets.values()].filter((r) => picked.has(r.code));
    // One basket only: that one basket's row, not a requested-access row for another one.
    if (opts.onlyOneBasket) {
      const only = held.get(key) ?? requested.get(key);
      chosen = chosen.filter((r) => only?.has(r.code) && (!pickedStatuses || pickedStatuses.has(r.status)));
    }
    if (chosen.length === 0) continue;
    if (opts.removeDuplicates && chosen.length > 1) {
      chosen.sort((a, b) => statusRank(a.status) - statusRank(b.status) || orderOf(a.code) - orderOf(b.code));
      chosen = [chosen[0]];
    }

    // Suppression list, as in every export: opted out of both -> left out; of email -> no email; of
    // WhatsApp -> no mobile. Someone left with neither an email nor a mobile is left out too.
    const optOut = optOutByPerson.get(key);
    if (optOut === "BOTH") continue;
    for (const r of chosen) {
      const email = optOut === "EMAIL" ? "" : r.email ?? "";
      const phone = optOut === "WHATSAPP" ? "" : r.phone ?? "";
      if (optOut && !email && !phone) continue;
      out.push({
        "First Name": toGreetingFirstName(r.firstName),
        Email: email,
        Phone: phone,
        Basket: portfolioCodeToName(r.code),
        Status: statusLabel(r.status),
        order: orderOf(r.code),
      });
    }
  }
  if (out.length === 0) return null;

  // Grouped by basket in the usual order, then by name.
  out.sort((a, b) => a.order - b.order || a["First Name"].localeCompare(b["First Name"]) || a.Email.localeCompare(b.Email));
  const sheetRows = out.map(({ order: _order, ...row }) => row);

  const worksheet = XLSX.utils.json_to_sheet(sheetRows, { header: [...HEADER] });
  worksheet["!autofilter"] = { ref: `A1:E${sheetRows.length + 1}` };
  worksheet["!cols"] = [{ wch: 16 }, { wch: 32 }, { wch: 15 }, { wch: 17 }, { wch: 17 }];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Campaign");

  return { buffer: XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer, count: sheetRows.length };
}
