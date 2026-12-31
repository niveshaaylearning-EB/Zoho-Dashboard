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
 * - onlyOneBasket: only people who hold exactly one basket in the picked statuses — counted over
 *   every basket on file, not just the picked ones — and that basket is one of the picked ones.
 *   With Active ticked, someone active in Green Energy and unsubscribed from Mid & Small Cap counts
 *   as one basket; with All clients ticked, as two.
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
    // Every basket, not only the picked ones: "only one basket" has to see the others too.
    .where(all ? undefined : inArray(clientPortfolios.subscriptionStatus, rawStatusesFor(opts.statusFilters)));

  // Per person, per basket, one row: if the same person (same PAN) is in a basket under two client
  // records, the one with the better status wins, so the email/phone kept is the one they're
  // subscribed under.
  type Row = (typeof rows)[number];
  const byPerson = new Map<string, Map<string, Row>>();
  for (const r of rows) {
    const key = personKey(r);
    let baskets = byPerson.get(key);
    if (!baskets) byPerson.set(key, (baskets = new Map()));
    const kept = baskets.get(r.code);
    if (!kept || statusRank(r.status) < statusRank(kept.status)) baskets.set(r.code, r);
  }

  const picked = new Set<string>(opts.portfolioCodes);
  const optOutByPerson = await loadOptOutByPerson();
  const out: { "First Name": string; Email: string; Phone: string; Basket: string; Status: string; order: number }[] = [];

  for (const [key, baskets] of byPerson) {
    if (opts.onlyOneBasket && baskets.size !== 1) continue;
    let chosen = [...baskets.values()].filter((r) => picked.has(r.code));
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
