import "server-only";
import { createHash } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { Job } from "@/db/schema";
import { aiConfigured, AiError } from "@/lib/ai/client";
import { getCategories, getPrefs, getProfile, type Prefs, type Profile } from "@/lib/settings";
import { aiMatch } from "./ai";
import { labelFor, ruleMatch, scoreFromFits, type MatchCategory, type MatchInputJob, type RuleMatch } from "./rules";

export type MatchContext = {
  profile: Profile;
  prefs: Prefs;
  categories: MatchCategory[];
  preferredCompanyIds: Set<number>;
  companyIndustry: Map<number, string | null>;
  profileHash: string;
};

export async function loadMatchContext(): Promise<MatchContext> {
  const db = await getDb();
  const [profile, prefs, cats, companies] = await Promise.all([
    getProfile(),
    getPrefs(),
    getCategories(),
    db
      .select({ id: schema.companies.id, isPreferred: schema.companies.isPreferred, industry: schema.companies.industry })
      .from(schema.companies),
  ]);
  const profileHash = createHash("sha1")
    .update(JSON.stringify([profile.skills, profile.experienceYears, profile.workHistory, profile.summary, prefs.preferredLpaMin, prefs.workModes, prefs.preferredLocations]))
    .digest("hex")
    .slice(0, 12);
  return {
    profile,
    prefs,
    categories: cats.filter((c) => c.enabled).map((c) => ({ key: c.key, titles: c.titles, minLpa: c.minLpa })),
    preferredCompanyIds: new Set(companies.filter((c) => c.isPreferred).map((c) => c.id)),
    companyIndustry: new Map(companies.map((c) => [c.id, c.industry])),
    profileHash,
  };
}

export function toMatchInput(job: Job, ctx: MatchContext): MatchInputJob {
  return {
    title: job.title,
    companyName: job.companyName,
    description: job.description,
    industry: job.industry,
    city: job.city,
    country: job.country,
    workMode: job.workMode,
    employmentType: job.employmentType,
    salaryMinLpa: job.salaryMinLpa,
    salaryMaxLpa: job.salaryMaxLpa,
    salaryType: job.salaryType,
    salaryRaw: job.salaryRaw,
    experienceMin: job.experienceMin,
    experienceMax: job.experienceMax,
    seniority: job.seniority,
    companyIndustry: job.companyId ? ctx.companyIndustry.get(job.companyId) : null,
    companyPreferred: job.companyId ? ctx.preferredCompanyIds.has(job.companyId) : false,
  };
}

export function rulesFor(job: Job, ctx: MatchContext): RuleMatch {
  return ruleMatch(toMatchInput(job, ctx), ctx.profile, ctx.prefs, ctx.categories);
}

type SaveableMatch = RuleMatch & { model?: string; summary?: string; interviewProbability?: number };

export async function saveMatch(jobId: number, m: SaveableMatch, method: "ai" | "rules", profileHash: string) {
  const db = await getDb();
  const values = {
    jobId,
    score: m.score,
    label: m.label,
    method,
    model: m.model ?? null,
    breakdown: m.breakdown,
    summary: m.summary ?? null,
    reasons: m.reasons,
    missingSkills: m.missingSkills,
    qualificationFit: m.qualificationFit === "unknown" ? null : m.qualificationFit,
    experienceGap: m.experienceGap,
    salaryAssessment: m.salaryAssessment,
    interviewProbability: m.interviewProbability ?? null,
    recommendation: m.recommendation,
    recommendationReason: m.recommendationReason,
    recommendedResumeTrack: m.recommendedResumeTrack,
    profileHash,
    createdAt: new Date(),
  };
  await db.insert(schema.jobMatches).values(values).onConflictDoUpdate({ target: schema.jobMatches.jobId, set: values });
  if (m.categoryKey) await db.update(schema.jobs).set({ categoryKey: m.categoryKey }).where(eq(schema.jobs.id, jobId));
}

export type AnalyzeOutcome = { analyzedAi: number; analyzedRules: number; aiFailures: number; aiErrors: string[] };

/**
 * Score jobs: rules for every job; Claude for jobs whose rule score passes the threshold
 * (up to the per-run cap). AI failures fall back to the rule score and are counted.
 */
export async function analyzeJobs(jobIds: number[], opts: { useAi?: boolean; maxAi?: number; force?: boolean } = {}): Promise<AnalyzeOutcome> {
  const out: AnalyzeOutcome = { analyzedAi: 0, analyzedRules: 0, aiFailures: 0, aiErrors: [] };
  if (!jobIds.length) return out;
  const db = await getDb();
  const ctx = await loadMatchContext();
  const rows = await db.select().from(schema.jobs).where(inArray(schema.jobs.id, jobIds));
  const useAi = (opts.useAi ?? ctx.prefs.aiEnabled) && aiConfigured();
  const maxAi = opts.maxAi ?? ctx.prefs.aiMaxJobsPerScan;

  const scored = rows.map((job) => ({ job, rule: rulesFor(job, ctx) }));
  const aiQueue = useAi
    ? scored
        .filter((s) => opts.force || s.rule.score >= ctx.prefs.aiMinRuleScore)
        .sort((a, b) => b.rule.score - a.rule.score)
        .slice(0, maxAi)
    : [];
  const aiIds = new Set(aiQueue.map((s) => s.job.id));

  for (const s of scored) {
    if (!aiIds.has(s.job.id)) {
      await saveMatch(s.job.id, s.rule, "rules", ctx.profileHash);
      out.analyzedRules++;
    }
  }

  let stop = false;
  const concurrency = Number(process.env.AI_CONCURRENCY ?? 3);
  let idx = 0;
  async function worker() {
    while (!stop && idx < aiQueue.length) {
      const s = aiQueue[idx++];
      try {
        const m = await aiMatch(toMatchInput(s.job, ctx), ctx.profile, ctx.prefs, s.rule);
        await saveMatch(s.job.id, m, "ai", ctx.profileHash);
        out.analyzedAi++;
      } catch (err) {
        out.aiFailures++;
        const msg = err instanceof Error ? err.message : String(err);
        if (out.aiErrors.length < 5 && !out.aiErrors.includes(msg)) out.aiErrors.push(msg);
        await saveMatch(s.job.id, s.rule, "rules", ctx.profileHash);
        out.analyzedRules++;
        // Configuration or service failures hit every call: stop calling the API for this run.
        // A refusal or malformed answer only affects this job.
        if (err instanceof AiError && err.stopRun) stop = true;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  // Anything left in the queue after a hard stop still gets a rule score.
  for (const s of aiQueue.slice(idx)) {
    await saveMatch(s.job.id, s.rule, "rules", ctx.profileHash);
    out.analyzedRules++;
  }
  return out;
}

/** Re-apply the current weights to every stored breakdown (no AI calls). */
export async function reweightAllMatches() {
  const db = await getDb();
  const prefs = await getPrefs();
  const rows = await db.select({ id: schema.jobMatches.id, breakdown: schema.jobMatches.breakdown }).from(schema.jobMatches);
  for (const r of rows) {
    const score = scoreFromFits(r.breakdown, prefs.scoringWeights);
    await db.update(schema.jobMatches).set({ score, label: labelFor(score) }).where(eq(schema.jobMatches.id, r.id));
  }
  return rows.length;
}
