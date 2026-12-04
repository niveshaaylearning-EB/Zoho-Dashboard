import type { MatchBreakdown, ScoringWeights } from "@/db/schema";
import { normalizeTitle } from "@/lib/parse/normalize";
import {
  ADJACENT_INDUSTRY,
  FINANCE_INDUSTRY,
  FOREIGN_LANGUAGE_TITLE,
  OFF_PROFILE_TITLE,
  OTHER_FUNCTION_TITLE,
  RELEVANT_TITLE,
  canonicalSkillsFor,
  skillsInText,
} from "./vocab";

export type MatchInputJob = {
  title: string;
  companyName: string;
  description: string;
  industry?: string | null;
  city?: string | null;
  /** "India", or for an international remote role the region it is open to ("Worldwide", "APAC", …). */
  country?: string | null;
  workMode: string;
  employmentType?: string | null;
  salaryMinLpa?: number | null;
  salaryMaxLpa?: number | null;
  salaryType?: string | null;
  salaryRaw?: string | null;
  experienceMin?: number | null;
  experienceMax?: number | null;
  seniority?: string | null;
  companyIndustry?: string | null;
  companyPreferred?: boolean;
};

export type MatchProfile = {
  experienceYears: number;
  skills: string[];
  industries: string[];
  openToRelocation: boolean;
  headline?: string;
  workHistory?: { title: string; company: string }[];
};

export type MatchPrefs = {
  minMonthlySalary: number;
  preferredLpaMin: number;
  preferredLpaMax: number;
  workModes: string[];
  preferredLocations: string[];
  additionalLocations: string[];
  remoteAllIndia: boolean;
  /** Remote roles at employers abroad that are open to applicants in India. */
  internationalRemote?: boolean;
  scoringWeights: ScoringWeights;
  employmentTypes: string[];
};

export type MatchCategory = { key: string; titles: string[]; minLpa?: number | null };

export type RuleMatch = {
  score: number;
  label: MatchLabel;
  breakdown: MatchBreakdown;
  reasons: string[];
  missingSkills: string[];
  qualificationFit: "underqualified" | "good_fit" | "overqualified" | "unknown";
  experienceGap: string | null;
  salaryAssessment: string;
  recommendation: "apply" | "consider" | "skip";
  recommendationReason: string;
  recommendedResumeTrack: string;
  categoryKey: string | null;
};

export type MatchLabel = "excellent" | "good" | "moderate" | "low";

export function labelFor(score: number): MatchLabel {
  if (score >= 85) return "excellent";
  if (score >= 70) return "good";
  if (score >= 50) return "moderate";
  return "low";
}

export const LABEL_TEXT: Record<MatchLabel, string> = {
  excellent: "Excellent Match",
  good: "Good Match",
  moderate: "Moderate Match",
  low: "Low Match",
};

export function normalizeWeights(w: ScoringWeights): ScoringWeights {
  const total = Object.values(w).reduce((a, b) => a + (Number(b) || 0), 0) || 1;
  const k = 100 / total;
  return {
    experience: w.experience * k,
    skills: w.skills * k,
    industry: w.industry * k,
    responsibilities: w.responsibilities * k,
    salary: w.salary * k,
    location: w.location * k,
  };
}

/**
 * The most experience a junior title usually asks for (executive, associate, analyst, officer, specialist; intern,
 * trainee, junior). Used when an ad states no maximum, the way SENIORITY_MIN_YEARS stands in for a missing minimum.
 */
const SENIORITY_TYPICAL_MAX_YEARS: Record<string, number> = { individual: 4, entry: 2 };

const SENIORITY_MIN_YEARS: Record<string, number> = {
  leadership: 12,
  senior_manager: 9,
  manager: 5,
  lead: 3,
  senior: 3,
  individual: 0,
  entry: 0,
  unspecified: 0,
};

const STOP_WORDS = new Set(["and", "of", "the", "for", "in", "to", "with", "at", "from"]);
/**
 * Level and generic role words say nothing about a job's function: "Procurement Specialist" must not look like
 * "Salesforce Operations Specialist", nor "Assistant Manager – Internal Audit" like "Assistant Manager – Operations".
 */
const GENERIC_TITLE_WORDS = new Set([
  "manager", "assistant", "associate", "senior", "junior", "lead", "leader", "head", "chief", "officer", "executive",
  "specialist", "analyst", "director", "deputy", "principal", "trainee", "intern", "avp", "vp", "svp", "vice",
  "president", "coordinator", "consultant", "staff", "member", "ii", "iii", "iv", "level", "grade",
]);

function tokenSet(s: string) {
  return new Set(
    normalizeTitle(s)
      .split(" ")
      .filter((w) => w.length > 1 && !STOP_WORDS.has(w) && !GENERIC_TITLE_WORDS.has(w)),
  );
}

/**
 * sim: how much of target title b the job title a covers. A job title at least as long as the target may carry extra
 * words ("Customer Success Manager, Enterprise"); a shorter one must contain all of the target's words, so
 * "Marketing Specialist" only half-matches "Marketing Operations Manager". closeness (Jaccard) breaks ties toward
 * the nearest title.
 */
function titleMatch(a: string, b: string) {
  const A = tokenSet(a);
  const B = tokenSet(b);
  if (!A.size || !B.size) return { sim: 0, closeness: 0 };
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return { sim: inter / Math.max(Math.min(A.size, B.size + 1), B.size), closeness: inter / (A.size + B.size - inter) };
}

function titleSimilarity(a: string, b: string) {
  return titleMatch(a, b).sim;
}

export function classifyCategory(title: string, maxLpa: number | null | undefined, categories: MatchCategory[]) {
  let best: { key: string; sim: number; closeness: number } | null = null;
  for (const c of categories) {
    if (c.minLpa) continue; // salary-gated categories handled below
    for (const t of c.titles) {
      const m = titleMatch(title, t);
      if (!best || m.sim > best.sim || (m.sim === best.sim && m.closeness > best.closeness)) best = { key: c.key, ...m };
    }
  }
  const highPay = categories.find((c) => c.minLpa);
  if (highPay && maxLpa != null && maxLpa >= (highPay.minLpa ?? 15)) {
    const sim = Math.max(...highPay.titles.map((t) => titleSimilarity(title, t)), 0);
    if (sim >= 0.5 || (best && best.sim >= 0.5)) return { key: highPay.key, sim: Math.max(sim, best?.sim ?? 0) };
  }
  return best && best.sim >= 0.34 ? best : { key: null as string | null, sim: best?.sim ?? 0 };
}

export function ruleMatch(job: MatchInputJob, profile: MatchProfile, prefs: MatchPrefs, categories: MatchCategory[]): RuleMatch {
  const text = `${job.title}\n${job.description}`;
  const reasons: string[] = [];
  // Salary-gated categories (e.g. F: ₹15 LPA+) need a salary the employer actually advertised, not an aggregator estimate.
  const cat = classifyCategory(job.title, job.salaryType === "estimated" ? null : job.salaryMaxLpa, categories);

  /* Experience */
  const yrs = profile.experienceYears;
  let expC = 0.6;
  let qualificationFit: RuleMatch["qualificationFit"] = "unknown";
  let experienceGap: string | null = null;
  const reqMin = job.experienceMin ?? null;
  const reqMax = job.experienceMax ?? null;
  const seniorityMin = SENIORITY_MIN_YEARS[job.seniority ?? "unspecified"] ?? 0;
  const effectiveMin = reqMin ?? (seniorityMin > 0 ? seniorityMin : null);
  // With no stated maximum, a junior title implies its level's usual range, unless the ad itself asks for more.
  const seniorityMax = SENIORITY_TYPICAL_MAX_YEARS[job.seniority ?? "unspecified"];
  const effectiveMax = reqMax ?? (seniorityMax != null && (reqMin ?? 0) <= seniorityMax ? seniorityMax : null);
  if (effectiveMin != null && yrs < effectiveMin) {
    const gap = effectiveMin - yrs;
    expC = gap <= 1 ? 0.65 : gap <= 2 ? 0.4 : gap <= 4 ? 0.2 : 0.05;
    qualificationFit = "underqualified";
    experienceGap = `Requires ${effectiveMin}+ years${reqMin == null ? " (inferred from seniority)" : ""}; you have ${yrs}. Gap of ${gap} year${gap === 1 ? "" : "s"}.`;
  } else if (effectiveMax != null && yrs > effectiveMax + 1) {
    // A role pitched well below your experience fits less well than one whose experience is unknown (0.6).
    const over = yrs - effectiveMax;
    expC = over <= 3 ? 0.5 : 0.4;
    qualificationFit = "overqualified";
    experienceGap =
      reqMax != null
        ? `The role targets up to ${reqMax} years; you have ${yrs}.`
        : `The title suggests a junior role (usually up to ${effectiveMax} years); you have ${yrs}.`;
    reasons.push(`${experienceGap} You may be overqualified.`);
  } else if (effectiveMin != null || reqMax != null) {
    expC = 1;
    qualificationFit = "good_fit";
    reasons.push(`Experience requirement (${reqMin ?? effectiveMin}${reqMax ? `–${reqMax}` : "+"} yrs) fits your ${yrs} years.`);
  }

  /* Skills */
  const have = canonicalSkillsFor(profile.skills);
  const wanted = skillsInText(text);
  const matched = wanted.filter((s) => have.has(s));
  const missingSkills = wanted.filter((s) => !have.has(s));
  const skillC = wanted.length === 0 ? 0.35 : Math.min(1, matched.length / Math.min(Math.max(wanted.length, 3), 6));
  if (matched.length) reasons.push(`Skill overlap: ${matched.slice(0, 6).join(", ")}.`);

  /* Industry */
  const indText = `${job.industry ?? ""} ${job.companyIndustry ?? ""} ${job.companyName} ${job.description.slice(0, 3000)}`;
  const indC = FINANCE_INDUSTRY.test(indText) ? 1 : ADJACENT_INDUSTRY.test(indText) ? 0.6 : 0.25;
  if (indC === 1) reasons.push("Financial-services / fintech employer or domain.");

  /* Responsibilities / role relevance */
  let respC: number;
  const foreignLanguage = FOREIGN_LANGUAGE_TITLE.test(job.title);
  const levelOnly = tokenSet(job.title).size === 0;
  if (foreignLanguage) respC = 0;
  else if (OTHER_FUNCTION_TITLE.test(job.title)) respC = 0;
  else if (OFF_PROFILE_TITLE.test(job.title) && !RELEVANT_TITLE.test(job.title)) respC = 0;
  else if (levelOnly) respC = 0.4; // title is only level words ("Senior Manager"): no evidence either way
  else {
    const sim = cat.sim;
    respC = Math.min(1, sim * 1.1 + (RELEVANT_TITLE.test(job.title) ? 0.25 : 0));
  }
  if (foreignLanguage) reasons.push("The title asks for a language that is not in your profile.");
  else if (respC >= 0.7) reasons.push("Title closely matches your target roles.");
  else if (levelOnly) reasons.push("The title names only a level, not a function: check the description.");
  else if (respC >= 0.4) reasons.push("Title partly matches your target roles.");
  else if (respC > 0) reasons.push("Title only loosely matches your target roles.");
  else reasons.push("Title is outside your target roles.");

  /* Salary */
  const minAnnualLpa = (prefs.minMonthlySalary * 12) / 1e5;
  let salC = 0.5;
  let salaryAssessment = "Salary not disclosed — confirm with recruiter.";
  if (job.salaryMaxLpa != null) {
    const top = job.salaryMaxLpa;
    const label = job.salaryType === "estimated" ? "Estimated" : "Advertised";
    if (top >= prefs.preferredLpaMin) {
      salC = 1;
      salaryAssessment = `${label} range reaches your preferred ₹${prefs.preferredLpaMin} LPA+.`;
    } else if (top >= minAnnualLpa) {
      salC = 0.65;
      salaryAssessment = `${label} range meets your minimum (₹${minAnnualLpa.toFixed(1)} LPA) but is below the preferred band.`;
    } else {
      salC = 0.1;
      salaryAssessment = `${label} range tops out below your minimum of ₹${minAnnualLpa.toFixed(1)} LPA.`;
    }
    // Pay advertised in another currency is converted at the ECB reference rate; say so next to the comparison.
    if (job.salaryRaw && /≈₹/.test(job.salaryRaw)) salaryAssessment += ` Converted from ${job.salaryRaw}.`;
  }

  /* Location / work mode */
  const pref = prefs.preferredLocations.map((s) => s.toLowerCase());
  const extra = prefs.additionalLocations.map((s) => s.toLowerCase());
  const city = (job.city ?? "").toLowerCase();
  const international = !!job.country && job.country !== "India";
  let locC = 0.5;
  if (job.workMode !== "unknown" && !prefs.workModes.includes(job.workMode)) locC = 0.1;
  else if (international) locC = prefs.internationalRemote === false ? 0.1 : 1;
  else if (job.workMode === "remote") locC = prefs.remoteAllIndia ? 1 : 0.8;
  else if (city && pref.includes(city)) locC = 1;
  else if (city && extra.includes(city)) locC = 0.8;
  else if (city) locC = profile.openToRelocation ? 0.5 : 0.25;
  if (international) reasons.push(`Remote role open to applicants in India (${job.country}); the employer is abroad.`);
  else if (job.workMode === "remote") reasons.push("Remote role (open across India).");
  else if (locC >= 0.8 && job.city) reasons.push(`Located in ${job.city}, one of your target cities.`);

  if (job.companyPreferred) reasons.push(`${job.companyName} is on your preferred-employer list.`);

  // Breakdown stores fit (0–1) per parameter; the score applies the current weights.
  const breakdown: MatchBreakdown = {
    experience: round2(expC),
    skills: round2(skillC),
    industry: round2(indC),
    responsibilities: round2(respC),
    salary: round2(salC),
    location: round2(locC),
  };
  const score = scoreFromFits(breakdown, prefs.scoringWeights);
  const label = labelFor(score);

  let recommendation: RuleMatch["recommendation"] = score >= 70 ? "apply" : score >= 50 ? "consider" : "skip";
  let recommendationReason =
    recommendation === "apply" ? "Strong overall fit." : recommendation === "consider" ? "Partial fit — review the gaps first." : "Weak fit for your profile.";
  if (qualificationFit === "underqualified" && expC < 0.4) {
    recommendation = recommendation === "apply" ? "consider" : recommendation;
    recommendationReason = `Experience gap flagged: ${experienceGap}`;
  } else if (qualificationFit === "overqualified" && recommendation === "apply") {
    recommendation = "consider";
    recommendationReason = `Pitched below your experience: ${experienceGap} Check the level and pay before applying.`;
  }

  return {
    score,
    label,
    breakdown,
    reasons,
    missingSkills,
    qualificationFit,
    experienceGap,
    salaryAssessment,
    recommendation,
    recommendationReason,
    recommendedResumeTrack: resumeTrackFor(cat.key, text),
    categoryKey: cat.key,
  };
}

export function resumeTrackFor(categoryKey: string | null, text: string): string {
  switch (categoryKey) {
    case "financial_ops":
      return "finance_ops";
    case "wealth":
      return "wealth";
    case "customer_success":
      return "customer_support";
    case "crm_sales_ops":
      return "crm_sales_ops";
    case "general_ops":
      return "business_ops";
  }
  if (/wealth|portfolio|investment/i.test(text)) return "wealth";
  if (/crm|salesforce|zoho|sales operations/i.test(text)) return "crm_sales_ops";
  if (/customer|client experience|support/i.test(text)) return "customer_support";
  if (/financ|broking|trading|fund/i.test(text)) return "finance_ops";
  return "business_ops";
}

function round2(v: number) {
  return Math.round(v * 100) / 100;
}

/**
 * The match score: the weighted fits, capped by how well the title fits. The title is the clearest evidence of what a
 * job is, so skills, industry and experience read from a long ad cannot make an unrelated role a match: an off-profile
 * title caps the score at 30 (below the default keep threshold), a loose title match at 45 (Low) and a partial one at
 * 69 (Moderate). Used for new matches and when the weights change.
 */
export function scoreFromFits(fits: MatchBreakdown, weights: ScoringWeights): number {
  const score = weightedScore(fits, weights);
  const title = Number(fits.responsibilities) || 0;
  if (title === 0) return Math.min(score, 30);
  if (title < 0.4) return Math.min(score, 45);
  if (title < 0.7) return Math.min(score, 69);
  return score;
}

/** Weighted 0–100 score from per-parameter fits (0–1). */
export function weightedScore(fits: MatchBreakdown, weights: ScoringWeights): number {
  const w = normalizeWeights(weights);
  const keys = Object.keys(w) as (keyof ScoringWeights)[];
  const total = keys.reduce((acc, k) => acc + w[k] * Math.max(0, Math.min(1, Number(fits[k]) || 0)), 0);
  return Math.max(0, Math.min(100, Math.round(total)));
}
