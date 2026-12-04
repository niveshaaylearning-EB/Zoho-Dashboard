/**
 * Parse Indian salary strings into annual CTC in lakhs (LPA).
 * Returns null figures when the text does not contain a usable INR amount —
 * we never guess a number.
 *
 * Handles: "₹8,00,000 - ₹12,00,000 a year", "8-12 Lacs P.A.", "12 LPA", "₹10L–₹15L",
 * "₹60,000 - ₹80,000 a month", "INR 1.2 Cr", "Up to 15 LPA", "Not disclosed".
 */
export type ParsedSalary = {
  minLpa: number | null;
  maxLpa: number | null;
  period: "year" | "month" | "hour" | null;
  currency: "INR" | "OTHER" | null;
};

const EMPTY: ParsedSalary = { minLpa: null, maxLpa: null, period: null, currency: null };

export function parseSalary(input: string | null | undefined): ParsedSalary {
  if (!input) return EMPTY;
  const raw = input.toLowerCase().replace(/\s+/g, " ").trim();
  if (!raw || /not disclosed|undisclosed|competitive|negotiable|as per (industry|company)|best in (the )?industry/.test(raw)) {
    return EMPTY;
  }
  if (/\$|usd|€|eur|£|gbp|aed|sgd/.test(raw) && !/₹|inr|rs\.?|rupee|lpa|lakh|lac|crore/.test(raw)) {
    return { ...EMPTY, currency: "OTHER" };
  }

  const period: ParsedSalary["period"] = /per hour|\/ ?hr|an hour|hourly/.test(raw)
    ? "hour"
    : /per month|\/ ?month|\/ ?mo\b|a month|monthly|p\.? ?m\.?\b|\bpm\b|per mensem/.test(raw)
      ? "month"
      : "year";

  // number + optional unit
  const re = /(\d+(?:,\d+)*(?:\.\d+)?)\s*(k|thousand|l|lacs?|lakhs?|lpa|cr|crores?)?\b/g;
  const tokens: { value: number; unit: string | null }[] = [];
  for (const m of raw.matchAll(re)) {
    const value = Number(m[1].replace(/,/g, ""));
    if (!isFinite(value) || value === 0) continue;
    tokens.push({ value, unit: m[2] ?? null });
  }
  if (!tokens.length) return EMPTY;

  const hasLakhWord = /lpa|lakh|lac|\bl\b|\d\s*l\b/.test(raw);
  const hasCroreWord = /\bcr\b|crore/.test(raw);
  // In a range like "8-12 lacs" the unit appears only on the last number.
  const sharedUnit = tokens.find((t) => t.unit)?.unit ?? null;

  const toRupees = (t: { value: number; unit: string | null }): number | null => {
    const unit = t.unit ?? sharedUnit;
    if (unit) {
      if (/^(l|lacs?|lakhs?|lpa)$/.test(unit)) return t.value * 1e5;
      if (/^(cr|crores?)$/.test(unit)) return t.value * 1e7;
      if (/^(k|thousand)$/.test(unit)) return t.value * 1e3;
    }
    if (t.value >= 1000) return t.value;
    if (hasCroreWord && t.value < 20) return t.value * 1e7;
    if (hasLakhWord && t.value < 500) return t.value * 1e5;
    return null; // a bare small number (e.g. years of experience) is not a salary
  };

  const rupees = tokens.map(toRupees).filter((v): v is number => v != null);
  if (!rupees.length) return EMPTY;

  // Use at most the first two amounts (a range); ignore trailing figures like variable pay.
  let [a, b] = rupees.length >= 2 ? [rupees[0], rupees[1]] : [rupees[0], rupees[0]];
  if (a > b) [a, b] = [b, a];

  const factor = period === "month" ? 12 : period === "hour" ? 2080 : 1;
  let minLpa = (a * factor) / 1e5;
  const maxLpa = (b * factor) / 1e5;

  // "Up to X" -> only a maximum is known.
  if (/up ?to|upto|max(imum)?/.test(raw) && rupees.length === 1) minLpa = NaN;

  const sane = (v: number) => isFinite(v) && v >= 0.5 && v <= 500;
  if (!sane(maxLpa)) return EMPTY;
  return {
    minLpa: sane(minLpa) ? round(minLpa) : null,
    maxLpa: round(maxLpa),
    period,
    currency: "INR",
  };
}

export function round(v: number, dp = 2) {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
}

export function lpaFromAnnualRupees(min?: number | null, max?: number | null) {
  const conv = (v?: number | null) => (v != null && isFinite(v) && v > 0 ? round(v / 1e5) : null);
  const minLpa = conv(min);
  const maxLpa = conv(max) ?? minLpa;
  return { minLpa: minLpa ?? maxLpa, maxLpa };
}

export const SALARY_BANDS = [
  { key: "lt6", label: "Below ₹6 LPA", min: 0, max: 6 },
  { key: "6-8", label: "₹6–8 LPA", min: 6, max: 8 },
  { key: "8-10", label: "₹8–10 LPA", min: 8, max: 10 },
  { key: "10-12", label: "₹10–12 LPA", min: 10, max: 12 },
  { key: "12-15", label: "₹12–15 LPA", min: 12, max: 15 },
  { key: "15-20", label: "₹15–20 LPA", min: 15, max: 20 },
  { key: "20-25", label: "₹20–25 LPA", min: 20, max: 25 },
  { key: "25+", label: "₹25 LPA+", min: 25, max: Infinity },
] as const;

/** Band by the top of the advertised/estimated range (what the role can pay). */
export function salaryBand(maxLpa: number | null | undefined): string {
  if (maxLpa == null) return "undisclosed";
  return SALARY_BANDS.find((b) => maxLpa >= b.min && maxLpa < b.max)?.key ?? "25+";
}

export function formatLpa(min?: number | null, max?: number | null): string {
  const f = (v: number) => (v >= 100 ? `${round(v / 100, 2)} Cr` : `${round(v, 1)}`);
  if (min == null && max == null) return "Not disclosed";
  if (min != null && max != null && Math.abs(min - max) > 0.01) return `₹${f(min)}–${f(max)} LPA`;
  if (min == null && max != null) return `Up to ₹${f(max)} LPA`;
  return `₹${f((max ?? min)!)} LPA`;
}

export function monthlyGross(lpa: number | null | undefined): number | null {
  return lpa == null ? null : Math.round((lpa * 1e5) / 12);
}

export function formatINR(v: number | null | undefined): string {
  if (v == null) return "—";
  return "₹" + Math.round(v).toLocaleString("en-IN");
}

/**
 * Monthly in-hand estimate under India's new tax regime.
 * Only meaningful for an advertised CTC; callers must label it as an estimate and show the assumptions.
 * Slabs: FY 2025-26 new regime (Budget 2025). Verify against the current year's rules.
 */
export const TAX_ASSUMPTIONS = {
  regime: "New tax regime, FY 2025-26 slabs",
  standardDeduction: 75000,
  basicPctOfCtc: 0.4,
  employerPfPct: 0.12,
  employeePfPct: 0.12,
  pfWageCap: 15000 * 12, // statutory wage ceiling; many employers contribute on capped basic
  professionalTaxAnnual: 2500,
  slabs: [
    [400000, 0],
    [800000, 0.05],
    [1200000, 0.1],
    [1600000, 0.15],
    [2000000, 0.2],
    [2400000, 0.25],
    [Infinity, 0.3],
  ] as [number, number][],
  rebateLimit: 1200000,
  cess: 0.04,
};

export function estimateMonthlyInHand(ctcLpa: number): { monthly: number; annualTax: number } {
  const A = TAX_ASSUMPTIONS;
  const ctc = ctcLpa * 1e5;
  const basic = ctc * A.basicPctOfCtc;
  const pfBase = Math.min(basic, A.pfWageCap);
  const employerPf = pfBase * A.employerPfPct;
  const gross = ctc - employerPf;
  const employeePf = pfBase * A.employeePfPct;
  const taxable = Math.max(0, gross - A.standardDeduction);
  let tax = 0;
  let prev = 0;
  for (const [limit, rate] of A.slabs) {
    if (taxable > prev) tax += (Math.min(taxable, limit) - prev) * rate;
    prev = limit;
  }
  if (taxable <= A.rebateLimit) tax = 0;
  // Marginal relief: tax payable cannot exceed income above the rebate limit.
  else tax = Math.min(tax, taxable - A.rebateLimit);
  tax = tax * (1 + A.cess);
  const net = gross - employeePf - tax - A.professionalTaxAnnual;
  return { monthly: Math.round(net / 12), annualTax: Math.round(tax) };
}
