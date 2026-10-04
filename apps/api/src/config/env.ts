import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  PORT: z.coerce.number().default(4000),
  // The email-content route (fetched by Zoho's servers, unauthenticated but signed-token-gated)
  // runs as its own small app on this separate port — only THIS port is ever tunneled to the
  // public internet (see lib/tunnelManager.ts), so the main app (auth, PII, real-send actions)
  // is never reachable from outside this machine's own network.
  CONTENT_PORT: z.coerce.number().default(4001),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(1),
  // Confirmation password gating any REAL send-to-every-client action (schedule/send) — never
  // the test-recipients send. Deliberately not configurable anywhere in the app's UI/API, only
  // here — matches the explicit "not from here, not from anywhere" requirement. Required (no
  // default) so the app refuses to boot rather than silently running with an empty/guessable one.
  REAL_SEND_CONFIRMATION_PASSWORD: z.string().min(1),
  // Publicly reachable base URL for this API. Required (non-mock) so Zoho's
  // servers can fetch rendered content via the signed content_url.
  PUBLIC_BASE_URL: z.string().default("http://localhost:4000"),
  // When true (default), the API spawns and manages its own Cloudflare quick tunnel and uses
  // its live URL instead of the static PUBLIC_BASE_URL above — see lib/tunnelManager.ts. Set
  // to false once a real permanent public URL (named tunnel / real hosting) is in place.
  AUTO_TUNNEL: z.coerce.boolean().default(true),
  WEB_ORIGIN: z.string().default("http://localhost:3000"),

  ZOHO_MOCK: z
    .string()
    .default("true")
    .transform((v) => v === "true"),
  ZOHO_ACCOUNTS_DOMAIN: z.string().default("accounts.zoho.in"),
  ZOHO_API_DOMAIN: z.string().default("marketingautomation.zoho.com"),
  ZOHO_CLIENT_ID: z.string().default(""),
  ZOHO_CLIENT_SECRET: z.string().default(""),
  ZOHO_REFRESH_TOKEN: z.string().default(""),
  ZOHO_FROM_EMAIL: z.string().default(""),
  ZOHO_FROM_NAME: z.string().default(""),
  ZOHO_TEST_LIST_KEY: z.string().default(""),
  // Optional override; if unset, the account's first topic (via GET /api/v1/topics) is used.
  ZOHO_DEFAULT_TOPIC_ID: z.string().default(""),

  ANTHROPIC_API_KEY: z.string().default(""),
  GEMINI_API_KEY: z.string().default(""),

  // WhatsApp batch-sending queue (BullMQ). Optional so the app still boots
  // without Redis configured — only WhatsApp send/test-send needs it.
  REDIS_URL: z.string().default(""),
  WHATSAPP_BATCH_SIZE: z.coerce.number().default(200),
  WHATSAPP_RATE_LIMIT_PER_5MIN: z.coerce.number().default(90),

  // Zoho email template sync (no Zoho API for this — drives a real, already-logged-in
  // browser session over CDP). See integrations/zohoBrowser/ and services/templateSyncService.ts.
  ZOHO_BROWSER_CDP_URL: z.string().default("http://localhost:9333"),
  ZOHO_MA_ORG_ID: z.string().default("60069653796"),
  // Minutes between scheduled sync attempts; 0 disables the scheduled check (manual button still works).
  TEMPLATE_SYNC_INTERVAL_MINUTES: z.coerce.number().default(60),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment configuration:", parsed.error.flatten().fieldErrors);
  throw new Error("Invalid environment configuration");
}

export const env = parsed.data;
