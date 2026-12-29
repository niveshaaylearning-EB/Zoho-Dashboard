import "dotenv/config";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

// Amazon's public list of RDS/Lightsail database certificates, kept in this repo (certs/).
const DEFAULT_DATABASE_CA_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../certs/aws-rds-global-bundle.pem");

const envSchema = z.object({
  PORT: z.coerce.number().default(4000),
  // The email-content route (fetched by Zoho's servers, unauthenticated but signed-token-gated)
  // runs as its own small app on this separate port — only THIS port is ever tunneled to the
  // public internet (see lib/tunnelManager.ts), so the main app (auth, PII, real-send actions)
  // is never reachable from outside this machine's own network.
  CONTENT_PORT: z.coerce.number().default(4001),
  // The one PostgreSQL database every section keeps all its data in (README: "Where the data lives").
  // Other company apps share it, so each section has a schema of its own: this app's tables are in
  // DATABASE_SCHEMA (default hub — packages/db reads it), the engines' in hub_distributor,
  // hub_email_tracker and hub_jobs (lib/*Engine.ts passes those), the CRM's in dash_data.
  DATABASE_URL: z.string().min(1),
  DATABASE_SCHEMA: z
    .string()
    .default("")
    .transform((v) => v.trim() || "hub")
    .refine((v) => /^[a-z_][a-z0-9_]{0,62}$/.test(v), "must be a plain lower-case name (letters, digits, _)"),
  // Certificates that verify the database server (TLS, verify-full) when it isn't on this machine;
  // passed to every engine too. Empty = the list in this repo (the Docker image sets its own path).
  DATABASE_CA_FILE: z
    .string()
    .default("")
    .transform((v) => v.trim() || DEFAULT_DATABASE_CA_FILE),
  // Signs everyone's session. The example file's placeholder is public, so it is refused.
  JWT_SECRET: z
    .string()
    .min(1)
    .refine((v) => !/change-me/i.test(v), "is still the example placeholder — set a long random value"),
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
  // (Parsed as text: z.coerce.boolean() turned "false" into true, so this could never be switched off.)
  AUTO_TUNNEL: z
    .string()
    .default("true")
    .transform((v) => v.trim().toLowerCase() !== "false"),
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

  // WhatsApp section (whatsapp/, routes/whatsapp.ts): the WhatsApp chats of the business number
  // connected in Zoho SalesIQ. One SalesIQ login (a Self Client refresh token with the scopes
  // SalesIQ.conversations.READ/CREATE/UPDATE + SalesIQ.operators.READ); replies go out under it and
  // the dashboard records who typed each one. Without the three keys the section shows "not set up".
  SALESIQ_CLIENT_ID: z.string().default(""),
  SALESIQ_CLIENT_SECRET: z.string().default(""),
  SALESIQ_REFRESH_TOKEN: z.string().default(""),
  SALESIQ_ACCOUNTS_DOMAIN: z.string().default("accounts.zoho.in"),
  SALESIQ_API_HOST: z.string().default("salesiq.zoho.in"),
  // The portal's screen name (salesiq.zoho.in/<screen name>/…).
  SALESIQ_PORTAL: z.string().default("niveshaay"),
  // Only chats that came in on this WhatsApp number are shown.
  SALESIQ_WHATSAPP_NUMBER: z.string().default("+917862966004"),
  // Minutes between background refreshes from SalesIQ (the webhook makes it instant); 0 = off.
  SALESIQ_SYNC_MINUTES: z.coerce.number().min(0).default(2),
  // Seconds between checks for chats waiting to be accepted, which are then accepted at once
  // (whatsapp/autoAccept.ts), around the clock; 0 = off.
  SALESIQ_AUTO_ACCEPT_SECONDS: z.coerce.number().min(0).default(5),
  // How far back the first refresh copies chats from.
  SALESIQ_BACKFILL_DAYS: z.coerce.number().min(1).default(120),
  // The SalesIQ webhook (routes/salesiqWebhook.ts): its URL carries ?key=<this> (32+ characters);
  // unset = the webhook answers 503. Optional: SalesIQ's public key(s) for its x-siqsignature header
  // (PEM, "\n" for line breaks; two keys separated by "||" while SalesIQ rotates them).
  SALESIQ_WEBHOOK_KEY: z.string().default(""),
  SALESIQ_WEBHOOK_PUBLIC_KEY: z.string().default(""),

  // Sign-in (see routes/auth.ts): only @ALLOWED_EMAIL_DOMAIN addresses; ADMIN_EMAIL is always an
  // approved ADMIN and is the one who approves everyone else's access requests.
  ADMIN_EMAIL: z.string().default("jay.chaudhari@niveshaay.com").transform((v) => v.trim().toLowerCase()),
  ALLOWED_EMAIL_DOMAIN: z.string().default("niveshaay.com").transform((v) => v.trim().toLowerCase()),
  // One-time code delivery. Email goes out via Outlook SMTP (SMTP_FROM / SMTP_PASSWORD), falling
  // back to Zoho CPaaS's email API (the key is tied to one CPaaS mail agent — the alias is kept
  // for reference, the API doesn't need it); WhatsApp via DoubleTick using the already-approved
  // "otp_login_pf_dashboard" Authentication template, same as the PF performance dashboard.
  SMTP_FROM: z.string().default(""),
  SMTP_PASSWORD: z.string().default(""),
  ZOHO_CPAAS_HOST: z.string().default("cpaas.zoho.in"),
  ZOHO_CPAAS_AGENT_ALIAS: z.string().default(""),
  // Full Authorization header value: "Zoho-enczapikey <send mail token>".
  ZOHO_CPAAS_API_KEY: z.string().default(""),
  DOUBLETICK_API_KEY: z.string().default(""),
  DOUBLETICK_WABA_NUMBER: z.string().default("+917859870559"),
  WHATSAPP_OTP_TEMPLATE: z.string().default("otp_login_pf_dashboard"),

  ANTHROPIC_API_KEY: z.string().default(""),

  // Section engines behind this app (see lib/emailTrackerEngine.ts, routes/emailTracker.ts).
  // INTERNAL_SECRET: engines use it to reach /internal (shared AI budget); never sent to browsers.
  INTERNAL_SECRET: z.string().default(""),
  EMAIL_TRACKER_ENABLED: z
    .string()
    .default("true")
    .transform((v) => v === "true"),
  EMAIL_TRACKER_PORT: z.coerce.number().default(4100),
  // The engine's own password; only this API knows it and adds it when forwarding a request
  // that already passed login + the Email tracker section check.
  EMAIL_TRACKER_SECRET: z.string().default(""),
  // The mailbox sorter (Claude Opus, copies emails into Complaints/Queries). Off until confirmed it
  // isn't also running somewhere else — two sorters on one mailbox would double the work and cost.
  EMAIL_TRACKER_SORTER_ENABLED: z
    .string()
    .default("false")
    .transform((v) => v === "true"),
  PYTHON_BIN: z.string().default("python"),
  // Distributor section engine (lib/distributorEngine.ts, routes/distributor.ts): its server and
  // its screens, both local only. DISTRIBUTOR_SECRET is what the engine requires on every request.
  DISTRIBUTOR_ENABLED: z
    .string()
    .default("true")
    .transform((v) => v === "true"),
  DISTRIBUTOR_API_PORT: z.coerce.number().default(8100),
  DISTRIBUTOR_WEB_PORT: z.coerce.number().default(3100),
  DISTRIBUTOR_SECRET: z.string().default(""),
  // CRM section engine (lib/crmEngine.ts, routes/crm.ts): its FastAPI server, local only. Its
  // screens are a static build served by this API. CRM_SECRET is what the engine requires on every
  // request. Its own settings (mail, WhatsApp) arrive as CRM_ENV_*; its database is DATABASE_URL.
  CRM_ENABLED: z
    .string()
    .default("true")
    .transform((v) => v === "true"),
  CRM_API_PORT: z.coerce.number().default(8200),
  CRM_SECRET: z.string().default(""),
  // Business analysis section engine (lib/businessEngine.ts, routes/business.ts): its FastAPI server,
  // local only. Its screens are a static build served by this API. BUSINESS_SECRET is what the engine
  // requires on every request; left empty, a random one is made at each start (this API starts the
  // engine itself, so nothing else needs to know it). Its own settings arrive as BUSINESS_ENV_*.
  BUSINESS_ENABLED: z
    .string()
    .default("true")
    .transform((v) => v === "true"),
  BUSINESS_API_PORT: z.coerce.number().default(8400),
  BUSINESS_SECRET: z.string().default(""),
  // Jobs engine (lib/jobsEngine.ts, routes/jobs.ts): a Next.js app on 127.0.0.1, private to
  // JOBS_OWNER_EMAIL (config/jobsOwner.ts) — who may open it is NOT a setting. JOBS_SECRET (32+
  // characters) is what the engine requires on every request. Its own settings (API keys) arrive as
  // JOBS_ENV_*; locally it also reads services/jobs/.env.local.
  JOBS_ENABLED: z
    .string()
    .default("true")
    .transform((v) => v === "true"),
  JOBS_PORT: z.coerce.number().default(8300),
  JOBS_SECRET: z.string().default(""),
  // Claude is the primary model for stock-card extraction and the content check; Gemini is the
  // backup (Claude unavailable/declined) and takes over when the monthly budget is reached — see
  // services/aiBudget.ts. Postpaid key, so spend is capped: AI_MONTHLY_CAP_INR per calendar month
  // (India time), resetting on the 1st; the admin decides what happens once it's reached.
  CLAUDE_MODEL: z.string().default("claude-sonnet-5-5"),
  AI_MONTHLY_CAP_INR: z.coerce.number().default(2500),
  // The dashboard assistant (assistant/, routes/assistant.ts): answers questions from the sections'
  // own data. Its own monthly limit in ₹ (India-time calendar month), separate from the cap above;
  // the admin's app_settings value "assistant_monthly_cap_inr" overrides it. Model: ASSISTANT_MODEL,
  // else CLAUDE_MODEL. Effort: low | medium | high.
  ASSISTANT_MONTHLY_CAP_INR: z.coerce.number().positive().default(2000),
  ASSISTANT_MODEL: z.string().default(""),
  ASSISTANT_EFFORT: z.enum(["low", "medium", "high"]).default("medium"),
  // How many proxies sit in front of the API, so rate limits see each visitor's real address
  // rather than the proxy's. Unset: 1 in production (Easypanel's proxy), none in development.
  // Set 2 if the domain is also behind Cloudflare's proxy (orange cloud), "false" for none.
  TRUST_PROXY: z.string().optional(),
  // Anthropic bills in USD; costs are converted at this rate for the ₹ budget. Update it if the
  // rupee moves a lot — it only affects how the cap is counted, not what Anthropic charges.
  USD_INR_RATE: z.coerce.number().default(88),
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

// No BUSINESS_SECRET set: one random secret for this run, shared by the engine (lib/businessEngine.ts)
// and the proxy (routes/business.ts) — both read env.BUSINESS_SECRET, so no extra server setting.
if (!env.BUSINESS_SECRET) env.BUSINESS_SECRET = randomBytes(32).toString("hex");
