import express from "express";
import { communicationContentRouter } from "./routes/communications.js";

/**
 * A deliberately minimal, separate app for the one route Zoho's servers need to reach from the
 * public internet: the signed-token-gated, unauthenticated email-content endpoint. This runs on
 * its own port (env.CONTENT_PORT) and is the ONLY thing the Cloudflare tunnel ever exposes (see
 * lib/tunnelManager.ts) — the main app (auth, client PII, real-send actions) listens on a
 * different port that is never tunneled, so it's unreachable from outside this machine's own
 * network regardless of how the tunnel behaves.
 */
export function createContentApp() {
  const app = express();
  app.get("/health", (_req, res) => res.json({ ok: true }));
  app.use("/api/communications", communicationContentRouter);
  return app;
}
