import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { env } from "./config/env.js";
import { authRouter } from "./routes/auth.js";
import { accessRequestsRouter } from "./routes/accessRequests.js";
import { aiBudgetRouter } from "./routes/aiBudget.js";
import { assistantRouter } from "./routes/assistant.js";
import { communicationsRouter } from "./routes/communications.js";
import { zohoRouter } from "./routes/zoho.js";
import { templatesRouter } from "./routes/templates.js";
import { audienceFileRouter } from "./routes/audienceFile.js";
import { testRecipientsRouter } from "./routes/testRecipients.js";
import { subscriberExportRouter } from "./routes/subscriberExport.js";
import { birthdayExportRouter } from "./routes/birthdayExport.js";
import { campaignExportRouter } from "./routes/campaignExport.js";
import { suppressionListRouter } from "./routes/suppressionList.js";
import { emailTrackerRouter } from "./routes/emailTracker.js";
import { internalRouter } from "./routes/internal.js";
import { distributorRouter } from "./routes/distributor.js";
import { crmRouter } from "./routes/crm.js";
import { businessRouter } from "./routes/business.js";
import { partnerRouter } from "./routes/partner.js";
import { zohoFormsRouter } from "./routes/zohoForms.js";
import { framedSignIn, jobsRouter, requireJobsOwner } from "./routes/jobs.js";
import { dataImportRouter } from "./routes/dataImport.js";
import { expoRouter } from "./routes/expo.js";
import { meetGreetRouter } from "./routes/meetGreet.js";
import { whatsappRouter } from "./routes/whatsapp.js";
import { salesiqWebhookRouter } from "./routes/salesiqWebhook.js";
import { requireWhatsappUser } from "./config/whatsappAccess.js";
import { requireEmailUser } from "./config/emailAccess.js";
import { emailRouter } from "./routes/email.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { requireAuth, requireSection } from "./middleware/auth.js";

export function createApp() {
  const app = express();

  // Behind Easypanel's proxy every request arrives from the proxy's address; trusting exactly that
  // many hops makes req.ip each visitor's real address (for the sign-in rate limits) without
  // letting anyone fake it with their own X-Forwarded-For header.
  const trustProxy = env.TRUST_PROXY ?? (process.env.NODE_ENV === "production" ? "1" : "false");
  if (trustProxy !== "false") app.set("trust proxy", /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);

  app.use(cors({ origin: env.WEB_ORIGIN, credentials: true }));
  app.use(cookieParser());

  // Distributor section: login + section check, then streamed to its engine. Mounted before the
  // JSON body parser on purpose, so uploads and request bodies reach the engine untouched.
  app.use("/distributor-app", requireAuth, requireSection("DISTRIBUTOR"), distributorRouter);
  // CRM section: the same — login + section check, then its engine (and its static screens).
  app.use("/crm-app", requireAuth, requireSection("CRM"), crmRouter);
  // Business analysis section: the same — login + section check, then its engine (and its static
  // screens). Before the JSON body parser too: an upload is the whole dataset, streamed untouched.
  app.use("/business-app", requireAuth, requireSection("BUSINESS_ANALYSIS"), businessRouter);
  // The AIF link: the AIF team's CRM hands leads to our CRM section here. No sign-in; the shared key,
  // a size cap and rate limits instead, and only two exact paths (routes/partner.ts).
  app.use("/api/partner", partnerRouter);
  // Website form submissions from Zoho Forms -> the CRM's Website Leads page. No sign-in; a secret
  // key, a size cap and rate limits instead (routes/zohoForms.ts).
  app.use("/api/webhooks/zoho-forms", zohoFormsRouter);
  // SalesIQ conversation events -> the WhatsApp section, instantly. No sign-in; a key in the URL, a
  // size cap and rate limits, and it only ever triggers a re-read of a chat (routes/salesiqWebhook.ts).
  app.use("/api/webhooks/salesiq", salesiqWebhookRouter);
  // Jobs: PRIVATE TO ONE PERSON (config/jobsOwner.ts) — not a section, never grantable; anyone
  // but the owner (other admins included) gets 404. Then streamed to its engine.
  app.use("/jobs-app", framedSignIn, requireAuth, requireJobsOwner, jobsRouter);
  // Applying an uploaded subscription file sends every basket's parsed contacts back: 8.1 MB for the
  // 25-12-2026 file once dates of birth were added, and growing, so this one path gets more room.
  // Sign-in and the section check come first, so only Communication users can send a body this big.
  app.use("/api/audience-file/apply", requireAuth, requireSection("COMMUNICATION"), express.json({ limit: "25mb" }));
  // 10mb covers a phone-number CSV import at real list sizes (tens of thousands of rows).
  app.use(express.json({ limit: "10mb" }));

  app.get("/health", (_req, res) => res.json({ ok: true }));

  // The unauthenticated, signed-token content endpoint lives in its own app now (see
  // contentApp.ts) — it's the only thing the public tunnel ever exposes; this main app (auth,
  // client PII, real-send actions) is never tunneled.
  app.use("/api/auth", authRouter);
  app.use("/api/access-requests", accessRequestsRouter);
  app.use("/api/ai-budget", aiBudgetRouter);
  // The dashboard assistant: every signed-in person, answering only from their own sections.
  app.use("/api/assistant", assistantRouter);
  // The old one-time "Import data" route: kept only so it answers as before (switched off; never imports).
  app.use("/api/data-import", dataImportRouter);
  // Everything in the Communication section — only for users given that section.
  const communication = [requireAuth, requireSection("COMMUNICATION")];
  app.use("/api/communications", ...communication, communicationsRouter);
  app.use("/api/zoho", ...communication, zohoRouter);
  app.use("/api/templates", ...communication, templatesRouter);
  app.use("/api/audience-file", ...communication, audienceFileRouter);
  app.use("/api/test-recipients", ...communication, testRecipientsRouter);
  app.use("/api/subscriber-export", ...communication, subscriberExportRouter);
  app.use("/api/birthday-export", ...communication, birthdayExportRouter);
  app.use("/api/campaign-export", ...communication, campaignExportRouter);
  app.use("/api/suppression-list", ...communication, suppressionListRouter);

  // Email tracker section: login + section check here, then forwarded to its engine.
  app.use("/api/email-tracker", requireAuth, requireSection("EMAIL_TRACKER"), emailTrackerRouter);

  // Expo section: event discovery, scoring and pipeline (routes/expo.ts, expo/*).
  app.use("/api/expo", requireAuth, requireSection("EXPO"), expoRouter);

  // Meet & Greet section: our client meet-and-greet events, their costs and turnout (routes/meetGreet.ts).
  app.use("/api/meet-greet", requireAuth, requireSection("MEET_GREET"), meetGreetRouter);

  // WhatsApp (SalesIQ chats): PRIVATE TO TWO PEOPLE (config/whatsappAccess.ts) — not a section,
  // never grantable; anyone else (other admins included) gets 404.
  app.use("/api/whatsapp", requireAuth, requireWhatsappUser, whatsappRouter);

  // Email (the research.smallcase@ inbox, with replies): PRIVATE TO THE SAME TWO PEOPLE
  // (config/emailAccess.ts) — not a section, never grantable; anyone else gets 404.
  app.use("/api/email", requireAuth, requireEmailUser, emailRouter);

  // Engine-to-app only (same machine + INTERNAL_SECRET) — see routes/internal.ts.
  app.use("/internal", internalRouter);

  app.use(errorHandler);

  return app;
}
