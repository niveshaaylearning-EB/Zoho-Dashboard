import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { env } from "./config/env.js";
import { authRouter } from "./routes/auth.js";
import { communicationsRouter, communicationContentRouter } from "./routes/communications.js";
import { zohoRouter } from "./routes/zoho.js";
import { templatesRouter } from "./routes/templates.js";
import { audienceFileRouter } from "./routes/audienceFile.js";
import { testRecipientsRouter } from "./routes/testRecipients.js";
import { subscriberExportRouter } from "./routes/subscriberExport.js";
import { errorHandler } from "./middleware/errorHandler.js";

export function createApp() {
  const app = express();

  app.use(cors({ origin: env.WEB_ORIGIN, credentials: true }));
  app.use(cookieParser());
  // 10mb covers a phone-number CSV import at real list sizes (tens of thousands of rows).
  app.use(express.json({ limit: "10mb" }));

  app.get("/health", (_req, res) => res.json({ ok: true }));

  // Unauthenticated, signed-token content endpoint — must be mounted before
  // communicationsRouter's own requireAuth-gated routes at the same base path.
  app.use("/api/communications", communicationContentRouter);

  app.use("/api/auth", authRouter);
  app.use("/api/communications", communicationsRouter);
  app.use("/api/zoho", zohoRouter);
  app.use("/api/templates", templatesRouter);
  app.use("/api/audience-file", audienceFileRouter);
  app.use("/api/test-recipients", testRecipientsRouter);
  app.use("/api/subscriber-export", subscriberExportRouter);

  app.use(errorHandler);

  return app;
}
