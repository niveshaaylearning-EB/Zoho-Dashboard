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
      portfolioName: clientPortfolios.portfolioName,
      status: clientPortfolios.subscriptionStatus,
      firstName: clients.firstName,
      lastName: clients.lastName,
      email: clients.email,
      phone: clients.phone,
    })
    .from(clientPortfolios)
    .innerJoin(clients, eq(clients.id, clientPortfolios.clientId))
    .where(and(...conditions))
    .orderBy(clientPortfolios.portfolioName, clients.firstName);

  const sheetRows = rows.map((r) => ({
    Basket: r.portfolioName,
    Status: r.status,
    "First Name": r.firstName,
    "Last Name": r.lastName ?? "",
    Email: r.email ?? "",
    Phone: r.phone ?? "",
  }));

  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.json_to_sheet(sheetRows, {
    header: ["Basket", "Status", "First Name", "Last Name", "Email", "Phone"],
  });
  XLSX.utils.book_append_sheet(workbook, worksheet, "Subscribers");

  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
