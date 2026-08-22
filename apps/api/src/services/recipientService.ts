import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { db, clients, clientPortfolios, testRecipients } from "@crm/db";
import type { ClientSelection } from "@crm/shared";
import { HttpError } from "../lib/asyncHandler.js";

export interface EligibleClient {
  client: typeof clients.$inferSelect;
  portfolio: typeof clientPortfolios.$inferSelect | null;
}

/**
 * TEST_LIST resolves to the editable test_recipients table instead of this portfolio's real
 * audience — deliberately bypasses client_portfolios entirely (no portfolio row created/used)
 * so it can never collide with, or get wiped by, the real basket-audience replace logic in
 * audienceFileImportService. Test recipients are mirrored into `clients` only because
 * communication_recipients.clientId is a required FK — reuses an existing client row by email
 * if the person (e.g. an already-real subscriber) is already there.
 */
async function resolveTestListClients(): Promise<EligibleClient[]> {
  const rows = await db.select().from(testRecipients);
  const results: EligibleClient[] = [];

  for (const r of rows) {
    const existing = await db.select().from(clients).where(eq(clients.email, r.email)).limit(1);
    let client = existing[0];

    if (!client) {
      const inserted = await db
        .insert(clients)
        .values({
          clientCode: `TEST-${r.id.slice(0, 8).toUpperCase()}`,
          firstName: r.name,
          email: r.email,
          phone: r.phone,
        })
        .onConflictDoNothing({ target: clients.email })
        .returning();
      client = inserted[0] ?? (await db.select().from(clients).where(eq(clients.email, r.email)).limit(1))[0];
    }

    if (client) results.push({ client, portfolio: null });
  }

  return results;
}

export async function resolveEligibleClients(
  portfolioCode: string,
  selection: ClientSelection,
): Promise<EligibleClient[]> {
  if (selection.mode === "TEST_LIST") {
    return resolveTestListClients();
  }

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
