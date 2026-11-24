import { and, eq, isNull, sql } from "drizzle-orm";
import { db, aiUsage, aiBudgetMonths } from "@crm/db";
import { env } from "../config/env.js";
import { sendEmail } from "../integrations/authMessaging.js";

/**
 * Monthly Claude budget (the Anthropic key is postpaid). Each calendar month in India time starts
 * at AI_MONTHLY_CAP_INR on Claude. At 80% the admin gets a heads-up email; at 100% Claude pauses
 * (Gemini handles everything) and the admin is asked to choose on the AI budget page: keep using
 * Claude with a new cap for the rest of the month (asked again if that's reached too), or switch
 * to Gemini until the month ends. Next month starts fresh at AI_MONTHLY_CAP_INR on Claude.
 *
 * The check happens before each call, so one call in flight can take spend slightly past the cap
 * (a few rupees at most — a single call costs ₹2–5).
 */

export type BudgetMode = "CLAUDE" | "PAUSED" | "GEMINI";
const NEAR_FRACTION = 0.8;

// USD per token, from Anthropic's price list. Unknown models fall back to the Sonnet 5.5 rate.
const USD_PER_TOKEN: Record<string, { input: number; output: number }> = {
  "claude-sonnet-5-5": { input: 2 / 1e6, output: 10 / 1e6 },
  "claude-opus-5-5": { input: 4 / 1e6, output: 20 / 1e6 },
  "claude-haiku-5-5": { input: 0.1 / 1e6, output: 0.5 / 1e6 },
};

export function currentMonth(): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit" }).formatToParts(new Date());
  return `${parts.find((p) => p.type === "year")!.value}-${parts.find((p) => p.type === "month")!.value}`;
}

function formatInr(n: number): string {
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
}

async function getOrCreateMonth(month = currentMonth()) {
  await db.insert(aiBudgetMonths).values({ month, capInr: env.AI_MONTHLY_CAP_INR, mode: "CLAUDE" }).onConflictDoNothing();
  const [row] = await db.select().from(aiBudgetMonths).where(eq(aiBudgetMonths.month, month)).limit(1);
  return row;
}

async function monthSpendInr(month: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`coalesce(sum(${aiUsage.costInr}), 0)::float8` })
    .from(aiUsage)
    .where(and(eq(aiUsage.month, month), eq(aiUsage.provider, "claude")));
  return row?.total ?? 0;
}

export async function getBudgetStatus() {
  const month = await getOrCreateMonth();
  const spentInr = await monthSpendInr(month.month);
  return {
    month: month.month,
    capInr: month.capInr,
    spentInr,
    mode: month.mode as BudgetMode,
    defaultCapInr: env.AI_MONTHLY_CAP_INR,
    model: env.CLAUDE_MODEL,
    claudeConfigured: Boolean(env.ANTHROPIC_API_KEY),
  };
}

const budgetPageUrl = () => `${env.WEB_ORIGIN}/ai-budget`;

// Sends the 80% and 100% emails once each per cap, and pauses Claude once the cap is reached.
async function checkThresholds(month: string) {
  const row = await getOrCreateMonth(month);
  const spent = await monthSpendInr(month);

  if (spent >= row.capInr && row.mode === "CLAUDE") {
    // Only the request that flips CLAUDE -> PAUSED sends the email, even if several race here.
    const flipped = await db
      .update(aiBudgetMonths)
      .set({ mode: "PAUSED", alertedCapAt: new Date(), updatedAt: new Date() })
      .where(and(eq(aiBudgetMonths.month, month), eq(aiBudgetMonths.mode, "CLAUDE")))
      .returning();
    if (flipped.length > 0) {
      sendEmail(
        env.ADMIN_EMAIL,
        `Claude budget reached: ${formatInr(spent)} of ${formatInr(row.capInr)}`,
        `This month's Claude spend has reached ${formatInr(spent)}, the ${formatInr(row.capInr)} limit.\n\n` +
          `Claude is paused and Gemini is handling stock cards and content checks for now. Choose what to do ` +
          `for the rest of the month — keep using Claude with a new limit, or stay on Gemini until the month ends:\n` +
          `${budgetPageUrl()}\n\nNext month starts again at ${formatInr(env.AI_MONTHLY_CAP_INR)} on Claude.`,
      ).catch((err) => console.error("[ai-budget] cap alert email failed:", err));
    }
    return;
  }

  if (spent >= row.capInr * NEAR_FRACTION && spent < row.capInr) {
    const claimed = await db
      .update(aiBudgetMonths)
      .set({ alertedNearAt: new Date() })
      .where(and(eq(aiBudgetMonths.month, month), isNull(aiBudgetMonths.alertedNearAt)))
      .returning();
    if (claimed.length > 0) {
      sendEmail(
        env.ADMIN_EMAIL,
        `Claude spend at ${Math.round((spent / row.capInr) * 100)}% of this month's limit`,
        `This month's Claude spend is ${formatInr(spent)} of the ${formatInr(row.capInr)} limit.\n\n` +
          `No action needed yet. When the limit is reached Claude pauses and you'll be asked whether to ` +
          `keep using it with a new limit or switch to Gemini:\n${budgetPageUrl()}`,
      ).catch((err) => console.error("[ai-budget] 80% alert email failed:", err));
    }
  }
}

/** Whether Claude may be used for the next call. False means: use Gemini. */
export async function claudeAllowed(): Promise<boolean> {
  if (!env.ANTHROPIC_API_KEY) return false;
  const month = currentMonth();
  await checkThresholds(month);
  const row = await getOrCreateMonth(month);
  return row.mode === "CLAUDE";
}

// Claude's web search tool is billed per search on top of tokens ($10 per 1,000 searches).
const USD_PER_WEB_SEARCH = 10 / 1000;

/** Records one Claude call against this month's budget and returns its cost in ₹. */
export async function recordClaudeUsage(feature: string, model: string, inputTokens: number, outputTokens: number, webSearches = 0): Promise<number> {
  const price = USD_PER_TOKEN[model] ?? USD_PER_TOKEN["claude-sonnet-5-5"];
  const costInr = (inputTokens * price.input + outputTokens * price.output + webSearches * USD_PER_WEB_SEARCH) * env.USD_INR_RATE;
  const month = currentMonth();
  await db.insert(aiUsage).values({ month, feature, provider: "claude", model, inputTokens, outputTokens, costInr });
  await checkThresholds(month);
  return costInr;
}

export async function recordGeminiUsage(feature: string, model: string) {
  await db.insert(aiUsage).values({ month: currentMonth(), feature, provider: "gemini", model });
}

/** The admin's choice once the cap is reached (or any time during the month). */
export async function decideBudget(action: "CONTINUE" | "GEMINI", newCapInr: number | undefined, userId: string) {
  const row = await getOrCreateMonth();
  if (action === "GEMINI") {
    await db.update(aiBudgetMonths).set({ mode: "GEMINI", updatedBy: userId, updatedAt: new Date() }).where(eq(aiBudgetMonths.month, row.month));
    return;
  }
  const spent = await monthSpendInr(row.month);
  if (!newCapInr || newCapInr <= spent) {
    throw new Error(`The new limit has to be more than this month's spend so far (${formatInr(spent)}).`);
  }
  await db
    .update(aiBudgetMonths)
    .set({ mode: "CLAUDE", capInr: newCapInr, alertedNearAt: null, alertedCapAt: null, updatedBy: userId, updatedAt: new Date() })
    .where(eq(aiBudgetMonths.month, row.month));
}
