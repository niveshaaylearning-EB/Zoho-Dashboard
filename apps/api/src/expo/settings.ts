import { eq } from "drizzle-orm";
import { db, expoSettings } from "@crm/db";

/**
 * Expo configuration, editable by the admin on Expo → Settings and stored in expo_settings.
 * Defaults follow the Expo Intelligence blueprint (sections 2, 4, 5, 9, 18, 21).
 */
export interface ExpoConfig {
  weights: {
    equity: Record<string, number>;
    aif: Record<string, number>;
    distribution: Record<string, number>;
  };
  // Lower bound of each priority band (blueprint §9).
  bands: { excellent: number; high: number; moderate: number; low: number };
  // Overall score = best relevant product score, reduced when evidence confidence is low.
  lowConfidencePenalty: number;
  cities: { tier1: string[]; gujarat: string[]; additional: string[] };
  // Query bank: tier "core" runs daily; "rotation" rotates through cities; "long" runs weekly.
  queries: { text: string; category: string; tier: "core" | "rotation" | "long" }[];
  budgets: {
    maxSearchesPerDay: number; // Claude web searches (~₹1 each) across all runs in a day
    maxSearchesPerRun: number;
    maxPagesPerRun: number; // pages read with AI per run
    maxScoringsPerRun: number;
  };
  schedule: {
    enabled: boolean;
    dailyHourIst: number; // core + rotation discovery, source monitor, deadline check
    weeklyDayIst: number; // 0 = Sunday: long-horizon search, re-verification, rescoring, suggestions
  };
  alerts: { highScore: number; strongProduct: number; deadlineDays: number; soonDays: number; email: boolean };
  // For travel/hotel estimates (blueprint §11). Empty until set.
  costAssumptions: { originCity: string; travelPerPersonInr: number; hotelPerNightInr: number; staffPerDayInr: number; people: number };
  models: { extraction: string; scoring: string; search: string };
}

const CORE = (category: string, texts: string[]) => texts.map((text) => ({ text, category, tier: "core" as const }));

export const DEFAULT_CONFIG: ExpoConfig = {
  weights: {
    equity: { retail_audience: 25, ifa_mfd_advisors: 25, market_relevance: 20, lead_generation: 15, cost_effectiveness: 10, geography: 5 },
    aif: { hni_uhni: 25, wealth_managers: 20, family_office_institutional: 20, alternatives_relevance: 15, networking: 10, cost_effectiveness: 10 },
    distribution: { ifa_mfd: 30, financial_advisors: 25, networking: 20, partnership: 15, geography: 10 },
  },
  bands: { excellent: 85, high: 70, moderate: 55, low: 40 },
  lowConfidencePenalty: 15,
  cities: {
    tier1: ["Mumbai", "Delhi NCR", "Bengaluru", "Hyderabad", "Pune", "Chennai", "Kolkata"],
    gujarat: ["Ahmedabad", "Surat", "Vadodara", "Gandhinagar", "Rajkot"],
    additional: ["Jaipur", "Indore", "Chandigarh", "Lucknow", "Kochi", "Coimbatore", "Nagpur"],
  },
  queries: [
    // {month} = this month and next ("November 2026", "December 2026"): catches events happening
    // soon that general "upcoming" searches miss. These run first in every core/manual run.
    ...CORE("financial_distribution", ["financial distributors expo India {month}"]),
    ...CORE("retail_investor", ["finance investment expo conference India {month}"]),
    ...CORE("financial_distribution", ["IFA conference India upcoming", "mutual fund distributor conference India", "MFD convention India upcoming", "financial advisor summit India"]),
    ...CORE("retail_investor", ["retail investor expo India upcoming", "stock market expo India", "investor conference India upcoming"]),
    ...CORE("wealth_management", ["wealth management summit India upcoming", "family office summit India", "HNI investment conference India"]),
    ...CORE("aif", ["alternative investment conference India", "AIF conference India"]),
    ...CORE("fintech", ["fintech expo India upcoming", "wealthtech conference India"]),
    { text: "fintech expo India exhibitor opportunities", category: "fintech", tier: "rotation" },
    { text: "wealth conference India sponsorship", category: "wealth_management", tier: "rotation" },
    { text: "investment expo {city} 2027", category: "retail_investor", tier: "rotation" },
    { text: "financial advisors meet {city}", category: "financial_distribution", tier: "rotation" },
    { text: "MFD IFA expo {city}", category: "financial_distribution", tier: "rotation" },
    { text: "wealth management event {city}", category: "wealth_management", tier: "rotation" },
    { text: "financial planner conference India", category: "financial_distribution", tier: "rotation" },
    { text: "trading and investing conference India", category: "retail_investor", tier: "rotation" },
    { text: "private equity investor summit India", category: "aif", tier: "rotation" },
    { text: "fintech summit India 2027", category: "fintech", tier: "long" },
    { text: "wealth management conference India 2027", category: "wealth_management", tier: "long" },
    { text: "mutual fund distributors summit 2027 India", category: "financial_distribution", tier: "long" },
    { text: "family office conference India 2027", category: "aif", tier: "long" },
  ],
  budgets: { maxSearchesPerDay: 10, maxSearchesPerRun: 10, maxPagesPerRun: 15, maxScoringsPerRun: 10 },
  // Off until the admin switches it on in Expo → Settings (so nothing spends before it's reviewed).
  schedule: { enabled: false, dailyHourIst: 7, weeklyDayIst: 0 },
  alerts: { highScore: 85, strongProduct: 75, deadlineDays: 7, soonDays: 30, email: true },
  costAssumptions: { originCity: "", travelPerPersonInr: 0, hotelPerNightInr: 0, staffPerDayInr: 0, people: 2 },
  models: { extraction: "claude-haiku-5-5", scoring: "claude-sonnet-5-5", search: "claude-haiku-5-5" },
};

let cache: { at: number; value: ExpoConfig } | null = null;

export async function getExpoConfig(): Promise<ExpoConfig> {
  if (cache && Date.now() - cache.at < 30_000) return cache.value;
  const [row] = await db.select().from(expoSettings).where(eq(expoSettings.key, "config")).limit(1);
  // Saved values override defaults key by key, so new settings get their defaults automatically.
  const saved = (row?.value ?? {}) as Partial<ExpoConfig>;
  const value: ExpoConfig = { ...DEFAULT_CONFIG, ...saved } as ExpoConfig;
  for (const k of ["weights", "bands", "cities", "budgets", "schedule", "alerts", "costAssumptions", "models"] as const) {
    (value as unknown as Record<string, unknown>)[k] = { ...(DEFAULT_CONFIG[k] as object), ...((saved[k] as object) ?? {}) };
  }
  cache = { at: Date.now(), value };
  return value;
}

export async function saveExpoConfig(value: ExpoConfig, userId: string) {
  await db
    .insert(expoSettings)
    .values({ key: "config", value, updatedBy: userId })
    .onConflictDoUpdate({ target: expoSettings.key, set: { value, updatedBy: userId, updatedAt: new Date() } });
  cache = null;
}

export function priorityFor(score: number, cfg: ExpoConfig): "EXCELLENT" | "HIGH" | "MODERATE" | "LOW" | "POOR" {
  if (score >= cfg.bands.excellent) return "EXCELLENT";
  if (score >= cfg.bands.high) return "HIGH";
  if (score >= cfg.bands.moderate) return "MODERATE";
  if (score >= cfg.bands.low) return "LOW";
  return "POOR";
}
