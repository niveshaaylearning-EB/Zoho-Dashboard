/**
 * Standalone, run-once script to push every basket's current file-imported audience into its
 * canonical Zoho list. Deliberately run via `npx tsx` directly (NOT through `npm run dev`'s
 * tsx watch) so it survives independently of the dev server's watch-and-restart lifecycle —
 * an earlier attempt to run this inline inside the dev server got silently killed when tsx
 * watch restarted the server after an unrelated file change.
 */
import { and, eq, isNotNull } from "drizzle-orm";
import { db, clients, clientPortfolios } from "@crm/db";
import { PORTFOLIOS } from "@crm/shared";
import { pushAllBasketsToZohoInBackground, type ParsedContact } from "../src/services/audienceFileImportService.js";

const contactsByPortfolio: Record<string, ParsedContact[]> = {};

for (const p of PORTFOLIOS) {
  const rows = await db
    .select({ email: clients.email, firstName: clients.firstName, phone: clients.phone })
    .from(clientPortfolios)
    .innerJoin(clients, eq(clients.id, clientPortfolios.clientId))
    .where(and(eq(clientPortfolios.portfolioCode, p.code), isNotNull(clientPortfolios.sourceListKey)));

  contactsByPortfolio[p.code] = rows
    .filter((r): r is { email: string; firstName: string; phone: string } => !!r.email && !!r.firstName && !!r.phone)
    .map((r) => ({ email: r.email, firstName: r.firstName, phone: r.phone }));

  console.log(`${p.name}: ${contactsByPortfolio[p.code].length} contact(s) to push`);
}

console.log("\nStarting push to Zoho — this process will keep running until every basket finishes...\n");
pushAllBasketsToZohoInBackground(contactsByPortfolio);

// pushAllBasketsToZohoInBackground is fire-and-forget; keep this process alive until it's done.
await new Promise(() => {});
