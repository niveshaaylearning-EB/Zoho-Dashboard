import "dotenv/config";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { db, pool } from "./client.js";
import { users, clients, clientPortfolios, communicationTemplates } from "./schema.js";

// Sample data for a NEW development database only: never into the shared database, which holds the
// real clients and users.
const dbHost = new URL(process.env.DATABASE_URL ?? "").hostname.replace(/^\[|\]$/g, "");
if (!["localhost", "127.0.0.1", "::1"].includes(dbHost)) {
  console.error("Refusing to seed: DATABASE_URL is not a database on this machine (the shared database holds live data).");
  process.exit(1);
}

// Sign-in is by one-time code (email/WhatsApp). Passwords are not used: these are random values
// nobody knows, kept only because the column is required.
const unusablePassword = () => bcrypt.hash(crypto.randomBytes(32).toString("base64url"), 10);

const GREEN_ENERGY_EMAIL_HTML = `
<h2>Your {{portfolio_name}} portfolio has been rebalanced</h2>
<p>Hi {{first_name}},</p>
<p>Your {{portfolio_name}} portfolio was rebalanced on {{rebalance_date}}. Log in to your
dashboard to review the updated allocation.</p>
<p>— Niveshaay Investment Advisors</p>
`.trim();

async function main() {
  console.log("Seeding admin + approver users...");
  const [admin] = await db
    .insert(users)
    .values({
      email: "jay.chaudhari@niveshaay.com",
      passwordHash: await unusablePassword(),
      name: "Jay Chaudhari",
      role: "ADMIN",
    })
    .onConflictDoNothing({ target: users.email })
    .returning();

  await db
    .insert(users)
    .values({
      email: "approver@niveshaay.com",
      passwordHash: await unusablePassword(),
      name: "Approver User",
      role: "APPROVER",
    })
    .onConflictDoNothing({ target: users.email });

  console.log("Seeding sample client + portfolio...");
  const [client] = await db
    .insert(clients)
    .values({
      clientCode: "CL-0001",
      firstName: "Riya",
      lastName: "Shah",
      email: "riya.shah@example.com",
      phone: "+919800000000",
      state: "Maharashtra",
      riskProfile: "MODERATE",
      startDate: "2023-01-15",
      status: "ACTIVE",
    })
    .onConflictDoNothing({ target: clients.clientCode })
    .returning();

  if (client) {
    await db.insert(clientPortfolios).values({
      clientId: client.id,
      portfolioCode: "GREEN_ENERGY",
      portfolioName: "Green Energy",
      subscriptionStatus: "ACTIVE",
      planType: "PREMIUM",
      cycle: "MONTHLY",
    });
  }

  console.log("Seeding communication templates...");
  await db
    .insert(communicationTemplates)
    .values([
      {
        templateCode: "GE_REBALANCE_EMAIL",
        channel: "EMAIL",
        portfolioCode: "GREEN_ENERGY",
        version: 1,
        subject: "Your {{portfolio_name}} portfolio has been rebalanced",
        content: GREEN_ENERGY_EMAIL_HTML,
        variables: ["first_name", "last_name", "rebalance_date", "portfolio_name"],
        isActive: true,
      },
      {
        templateCode: "GE_REBALANCE_WHATSAPP",
        channel: "WHATSAPP",
        portfolioCode: "GREEN_ENERGY",
        version: 1,
        subject: null,
        content:
          "Hi {{first_name}}, your {{portfolio_name}} portfolio was rebalanced on {{rebalance_date}}. Check your dashboard for details.",
        variables: ["first_name", "portfolio_name", "rebalance_date"],
        isActive: true,
      },
      {
        templateCode: "MSC_REBALANCE_EMAIL",
        channel: "EMAIL",
        portfolioCode: "MULTI_SECTOR_CORE",
        version: 1,
        subject: "Your {{portfolio_name}} portfolio has been rebalanced",
        content: GREEN_ENERGY_EMAIL_HTML,
        variables: ["first_name", "last_name", "rebalance_date", "portfolio_name"],
        isActive: true,
      },
      {
        templateCode: "MSC_REBALANCE_WHATSAPP",
        channel: "WHATSAPP",
        portfolioCode: "MULTI_SECTOR_CORE",
        version: 1,
        subject: null,
        content:
          "Hi {{first_name}}, your {{portfolio_name}} portfolio was rebalanced on {{rebalance_date}}. Check your dashboard for details.",
        variables: ["first_name", "portfolio_name", "rebalance_date"],
        isActive: true,
      },
    ])
    .onConflictDoNothing({ target: communicationTemplates.templateCode });

  console.log("Seed complete.", { adminSeeded: Boolean(admin) });
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
