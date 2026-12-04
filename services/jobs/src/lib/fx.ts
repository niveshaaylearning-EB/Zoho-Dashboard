import "server-only";
import { fetchJson } from "@/lib/sources/http";

/**
 * Foreign-currency salaries (international remote roles) converted to annual LPA with the European Central Bank's
 * daily reference rates, served without a key by the Frankfurter API. The original figure and the rate used are kept
 * in the salary text, so a converted number is never presented as something the employer wrote in rupees.
 */

type Rates = { inrPer: Record<string, number>; date: string; at: number };
let cache: Rates | null = null;
const TTL_MS = 12 * 3600 * 1000;

export async function inrRates(): Promise<Rates | null> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache;
  try {
    const base = process.env.FX_API_BASE || "https://api.frankfurter.dev/v1";
    const d = await fetchJson<{ date?: string; rates?: Record<string, number> }>(`${base}/latest?base=INR`, { timeoutMs: 15000 });
    const inrPer: Record<string, number> = { INR: 1 };
    for (const [cur, perInr] of Object.entries(d.rates ?? {})) if (perInr > 0) inrPer[cur.toUpperCase()] = 1 / perInr;
    if (Object.keys(inrPer).length > 1) cache = { inrPer, date: d.date ?? "", at: Date.now() };
  } catch {
    /* keep the last good rates; without any, salaries stay in their own currency */
  }
  return cache;
}

/** Test hook. */
export function resetFxCache() {
  cache = null;
}

export type ForeignSalary = { currency?: string | null; min?: number | null; max?: number | null; period?: string | null };

function periodOf(p: string | null | undefined): "year" | "month" | "hour" | "other" {
  const t = (p ?? "year").toLowerCase();
  if (/year|annual|annum/.test(t)) return "year";
  if (/month/.test(t)) return "month";
  if (/hour/.test(t)) return "hour";
  return "other";
}

const num = (v: number) => Math.round(v).toLocaleString("en-US");

/**
 * Advertised salary in another currency -> { minLpa, maxLpa, text }.
 * Hourly/weekly pay and unknown currencies are not converted (LPA null, text kept).
 * Returns null when the source gave no figure at all.
 */
export async function foreignSalaryToLpa(s: ForeignSalary): Promise<{ minLpa: number | null; maxLpa: number | null; text: string } | null> {
  const cur = (s.currency ?? "").toUpperCase().trim();
  const min = s.min && s.min > 0 ? s.min : null;
  const max = s.max && s.max > 0 ? s.max : null;
  if (!cur || (min == null && max == null)) return null;
  const period = periodOf(s.period);
  const range = min != null && max != null && max !== min ? `${num(min)}–${num(max)}` : `${min == null ? "up to " : max == null ? "from " : ""}${num((min ?? max)!)}`;
  const per = period === "year" ? "/yr" : period === "month" ? "/month" : period === "hour" ? "/hour" : "";
  const original = `${cur} ${range}${per}`;
  if (period === "hour" || period === "other") return { minLpa: null, maxLpa: null, text: original };

  const rates: { inrPer: Record<string, number>; date: string } | null = cur === "INR" ? { inrPer: { INR: 1 }, date: "" } : await inrRates();
  const rate = rates?.inrPer[cur];
  if (!rate) return { minLpa: null, maxLpa: null, text: original };
  const months = period === "month" ? 12 : 1;
  const lpa = (v: number | null) => (v == null ? null : Math.round(((v * months * rate) / 1e5) * 10) / 10);
  const lo = lpa(min ?? max);
  const hi = lpa(max ?? min);
  return {
    minLpa: lo,
    maxLpa: hi,
    text: cur === "INR" ? original : `${original} (≈₹${rate.toFixed(2)}/${cur}, ECB ${rates!.date})`,
  };
}
