import { and, eq, isNotNull } from "drizzle-orm";
import { db, clients, clientPortfolios } from "@crm/db";
import { portfolioCodeToName } from "@crm/shared";
import { getLeads } from "../integrations/zoho/leadsClient.js";
import { isAllowedAudienceListKey } from "../config/allowedAudienceLists.js";
import { HttpError } from "../lib/asyncHandler.js";

function generateClientCode(): string {
  return `CL-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
}

export interface JaySyncResult {
  totalContacts: number;
  clientsCreated: number;
  clientsExisting: number;
  portfolioLinksCreated: number;
  portfolioLinksRemoved: number;
}

/**
 * Pulls contacts from one of the allowed test lists (see allowedAudienceLists.ts — the
 * only lists this app is authorized to fetch) and links them to the given portfolio, so a
 * job for that portfolio has real recipients to resolve during testing. Safe to re-run:
 * upserts by email. Every sync REPLACES this portfolio's previously test-synced links (rows
 * with a non-null sourceListKey) with a fresh set from the list just selected, so "resolve
 * recipients" reflects only that list — not the union of every list ever tested against this
 * portfolio. Links that predate this feature or came from a real (non-test) source
 * (sourceListKey null) are left untouched.
 */
export async function syncClientsFromJayList(portfolioCode: string, listKey: string): Promise<JaySyncResult> {
  if (!isAllowedAudienceListKey(listKey)) {
    throw new HttpError(403, "That list isn't on the allowed audience-test-list allowlist");
  }
  const leads = await getLeads(listKey);
  const portfolioName = portfolioCodeToName(portfolioCode);

  const removed = await db
    .delete(clientPortfolios)
    .where(and(eq(clientPortfolios.portfolioCode, portfolioCode), isNotNull(clientPortfolios.sourceListKey)))
    .returning();
  const portfolioLinksRemoved = removed.length;

  let clientsCreated = 0;
  let clientsExisting = 0;
  let portfolioLinksCreated = 0;

  for (const lead of leads) {
    if (!lead.email) continue;

    const existing = await db.select().from(clients).where(eq(clients.email, lead.email)).limit(1);
    let client = existing[0];

    if (!client) {
      const inserted = await db
        .insert(clients)
        .values({
          clientCode: generateClientCode(),
          firstName: lead.firstName || lead.email.split("@")[0],
          lastName: lead.lastName,
          email: lead.email,
          phone: lead.phone,
        })
        .onConflictDoNothing({ target: clients.email })
        .returning();
      client = inserted[0];
      if (client) {
        clientsCreated++;
      } else {
        // Lost a race with a concurrent sync — re-read the row it created.
        client = (await db.select().from(clients).where(eq(clients.email, lead.email)).limit(1))[0];
        clientsExisting++;
      }
    } else {
      clientsExisting++;
    }

    if (!client) continue;

    const linked = await db
      .insert(clientPortfolios)
      .values({ clientId: client.id, portfolioCode, portfolioName, sourceListKey: listKey })
      .onConflictDoNothing({ target: [clientPortfolios.clientId, clientPortfolios.portfolioCode] })
      .returning();
    if (linked[0]) portfolioLinksCreated++;
  }

  return {
    totalContacts: leads.length,
    clientsCreated,
    clientsExisting,
    portfolioLinksCreated,
    portfolioLinksRemoved,
  };
}
