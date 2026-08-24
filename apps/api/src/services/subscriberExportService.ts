import * as XLSX from "xlsx";
import { and, eq, inArray } from "drizzle-orm";
import { db, clients, clientPortfolios } from "@crm/db";
import type { PortfolioCode } from "@crm/shared";
import { ACTIVE_CYCLE_STATUSES } from "../config/smallcaseNameMap.js";

export const SUBSCRIBER_STATUS_FILTERS = ["ACTIVE", "UNSUB", "ALL"] as const;
export type SubscriberStatusFilter = (typeof SUBSCRIBER_STATUS_FILTERS)[number];

/**
 * Builds an .xlsx workbook of subscribers for the given basket(s), filtered by status:
 * ACTIVE (SUBSCRIBED / GRACE PERIOD / SUBSCRIBED_USER_CANCELLED — see ACTIVE_CYCLE_STATUSES,
 * matching who actually gets pushed to Zoho), UNSUB (raw status "UNSUBSCRIBED" only), or ALL
 * (every stored status, including REQUESTED_ACCESS and anything else — the full history).
 */
export async function buildSubscriberExportWorkbook(
  portfolioCodes: PortfolioCode[],
  statusFilter: SubscriberStatusFilter,
): Promise<Buffer> {
  const conditions = [inArray(clientPortfolios.portfolioCode, portfolioCodes)];
  if (statusFilter === "ACTIVE") {
    conditions.push(inArray(clientPortfolios.subscriptionStatus, [...ACTIVE_CYCLE_STATUSES]));
  } else if (statusFilter === "UNSUB") {
    conditions.push(eq(clientPortfolios.subscriptionStatus, "UNSUBSCRIBED"));
  }

  const rows = await db
    .select({
      firstName: clients.firstName,
      email: clients.email,
      phone: clients.phone,
    })
    .from(clientPortfolios)
    .innerJoin(clients, eq(clients.id, clientPortfolios.clientId))
    .where(and(...conditions))
    .orderBy(clients.firstName);

  // Dedupe by email — with multiple baskets selected and no per-basket column in the export,
  // the same person appearing in two selected baskets would otherwise show up as an identical
  // duplicate row.
  const seen = new Set<string>();
  const sheetRows = rows
    .filter((r) => {
      const key = r.email ?? "";
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((r) => ({
      "First Name": r.firstName,
      Email: r.email ?? "",
      Phone: r.phone ?? "",
    }));

  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.json_to_sheet(sheetRows, {
    header: ["First Name", "Email", "Phone"],
  });
  XLSX.utils.book_append_sheet(workbook, worksheet, "Subscribers");

  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
