import { and, eq, sql } from "drizzle-orm";
import { db, aiUsage, appSettings } from "@crm/db";
import { env } from "../config/env.js";
import { ASSISTANT_FEATURE, claudePriceUsd, currentMonth } from "../services/aiBudget.js";
import { sendEmail } from "../integrations/authMessaging.js";

/**
 * The dashboard assistant's own monthly limit (₹2,000 by default), separate from the shared Claude
 * budget in services/aiBudget.ts. Every Claude call it makes is stored in ai_usage under the
 * "assistant" feature with its real cost (cache reads/writes and any fallback model included).
 * Once this month's spend reaches the limit the assistant stops answering until the 1st; the admin
 * is e-mailed once at 80% and once at 100%.
 */

const CAP_KEY = "assistant_monthly_cap_inr";
const alertKey = (month: string) => `assistant_alerts_${month}`;

// Prompt-cache pricing, as multiples of the input price.
const CACHE_WRITE = 1.25;
const CACHE_READ = 0.1;

export async function getAssistantCapInr(): Promise<number> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, CAP_KEY)).limit(1);
  const n = Number(row?.value);
  return row && Number.isFinite(n) && n > 0 ? n : env.ASSISTANT_MONTHLY_CAP_INR;
}

export async function assistantSpentInr(month = currentMonth()): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`coalesce(sum(${aiUsage.costInr}), 0)::float8` })
    .from(aiUsage)
    .where(and(eq(aiUsage.month, month), eq(aiUsage.feature, ASSISTANT_FEATURE)));
  return row?.total ?? 0;
}

export async function assistantBudget() {
  const month = currentMonth();
  const [capInr, spentInr] = await Promise.all([getAssistantCapInr(), assistantSpentInr(month)]);
  return { month, capInr, spentInr, left: Math.max(0, capInr - spentInr), reached: spentInr >= capInr };
}

/** The token counts of one model's part of a call. */
export type UsagePart = {
  model: string;
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
};

export function partCostInr(p: UsagePart): number {
  const price = claudePriceUsd(p.model);
  const input =
    (p.input_tokens ?? 0) * price.input +
    (p.cache_creation_input_tokens ?? 0) * price.input * CACHE_WRITE +
    (p.cache_read_input_tokens ?? 0) * price.input * CACHE_READ;
  return (input + (p.output_tokens ?? 0) * price.output) * env.USD_INR_RATE;
}

/** Stores one Claude call (one row per model that ran in it) and returns its cost in ₹. */
export async function recordAssistantUsage(parts: UsagePart[]): Promise<number> {
  let total = 0;
  for (const p of parts) {
    const costInr = partCostInr(p);
    total += costInr;
    await db.insert(aiUsage).values({
      month: currentMonth(),
      feature: ASSISTANT_FEATURE,
      provider: "claude",
      model: p.model,
      inputTokens: (p.input_tokens ?? 0) + (p.cache_creation_input_tokens ?? 0) + (p.cache_read_input_tokens ?? 0),
      outputTokens: p.output_tokens ?? 0,
      costInr,
    });
  }
  void checkAlerts().catch((err) => console.error("[assistant] budget alert failed:", err));
  return total;
}

const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;

async function checkAlerts() {
  const b = await assistantBudget();
  if (b.spentInr < b.capInr * 0.8) return;
  const key = alertKey(b.month);
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, key)).limit(1);
  const sent = (row?.value ?? {}) as { near?: boolean; cap?: boolean };
  const level = b.reached ? "cap" : "near";
  if (sent[level]) return;
  await db
    .insert(appSettings)
    .values({ key, value: { ...sent, [level]: true } })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: { ...sent, [level]: true }, updatedAt: new Date() } });
  const subject = b.reached
    ? `Dashboard assistant: this month's ${inr(b.capInr)} limit is reached`
    : `Dashboard assistant: ${Math.round((b.spentInr / b.capInr) * 100)}% of this month's limit used`;
  const text = b.reached
    ? `The dashboard assistant has spent ${inr(b.spentInr)} this month, the ${inr(b.capInr)} limit. It has stopped answering and starts again on the 1st.\n\nTo raise the limit, ask for the assistant_monthly_cap_inr setting to be changed.`
    : `The dashboard assistant has spent ${inr(b.spentInr)} of its ${inr(b.capInr)} limit this month. It stops answering when the limit is reached.`;
  await sendEmail(env.ADMIN_EMAIL, subject, text);
}
