import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { db, clients, clientPortfolios } from "@crm/db";
import type { ClientSelection } from "@crm/shared";
import { HttpError } from "../lib/asyncHandler.js";

export interface EligibleClient {
  client: typeof clients.$inferSelect;
  portfolio: typeof clientPortfolios.$inferSelect;
}

export async function resolveEligibleClients(
  portfolioCode: string,
  selection: ClientSelection,
): Promise<EligibleClient[]> {
  if (selection.mode === "SEGMENT") {
    // The spec's own suggested schema (Section 11) has no saved-segments
    // table yet. Rather than fabricate one silently, surface this as an
    // explicit gap until a segments table/design is agreed on.
    throw new HttpError(400, "Saved-segment selection is not implemented yet — use FILTER or MANUAL selection");
  }

  const conditions = [eq(clientPortfolios.portfolioCode, portfolioCode), eq(clients.status, "ACTIVE")];

  if (selection.mode === "MANUAL") {
    if (!selection.clientIds?.length) {
      throw new HttpError(400, "clientIds is required for MANUAL selection");
    }
    conditions.push(inArray(clients.id, selection.clientIds));
  }

  if (selection.mode === "FILTER" && selection.filter) {
    const f = selection.filter;
    if (f.subscriptionStatus) conditions.push(eq(clientPortfolios.subscriptionStatus, f.subscriptionStatus));
    if (f.planType) conditions.push(eq(clientPortfolios.planType, f.planType));
    if (f.cycle) conditions.push(eq(clientPortfolios.cycle, f.cycle));
    if (f.riskProfile) conditions.push(eq(clients.riskProfile, f.riskProfile));
    if (f.state) conditions.push(eq(clients.state, f.state));
    if (f.startDateFrom) conditions.push(gte(clients.startDate, f.startDateFrom));
    if (f.startDateTo) conditions.push(lte(clients.startDate, f.startDateTo));
  } else if (selection.mode === "ALL_ELIGIBLE" || selection.mode === "FILTER") {
    conditions.push(eq(clientPortfolios.subscriptionStatus, "ACTIVE"));
  }

  const rows = await db
    .select({ client: clients, portfolio: clientPortfolios })
    .from(clientPortfolios)
    .innerJoin(clients, eq(clients.id, clientPortfolios.clientId))
    .where(and(...conditions));

  return rows;
}
