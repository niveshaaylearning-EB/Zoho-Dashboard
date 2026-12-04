import "server-only";
import { z } from "zod";
import { structuredCall } from "@/lib/ai/client";
import type { MatchBreakdown } from "@/db/schema";
import type { MatchInputJob, MatchPrefs, MatchProfile, RuleMatch } from "./rules";
import { labelFor, scoreFromFits } from "./rules";
import { RESUME_TRACKS } from "@/lib/defaults-data";

const pct = z.number().describe("0-100");

const AiMatchSchema = z.object({
  fit: z.object({
    experience: pct.describe("How well the candidate's years and type of experience fit the role, 0-100"),
    skills: pct.describe("Overlap between the candidate's skills and the skills the job needs, 0-100"),
    industry: pct.describe("Relevance of the employer/industry to the candidate's financial-services background, 0-100"),
    responsibilities: pct.describe("How closely the day-to-day responsibilities match what the candidate has done, 0-100"),
    salary: pct.describe("Salary suitability vs the candidate's expectations; 50 if undisclosed, 0-100"),
    location: pct.describe("Location / work-mode suitability vs preferences, 0-100"),
  }),
  summary: z.string().describe("2-3 sentence summary of the role and the fit"),
  why_match: z.array(z.string()).describe("Concrete reasons this job matches the profile (max 5)"),
  missing_skills: z.array(z.string()).describe("Skills, tools, certifications or experience the job asks for that the profile lacks (max 8)"),
  qualification_fit: z.enum(["underqualified", "good_fit", "overqualified"]),
  experience_gap: z.string().nullable().describe("If the job needs materially more experience or seniority, describe the gap; else null"),
  salary_assessment: z.string().describe("Salary suitability. Never invent a figure; if undisclosed say so"),
  interview_probability: pct.describe("AI estimate of the chance of getting an interview, 0-100. An estimate, not a prediction"),
  recommendation: z.enum(["apply", "consider", "skip"]),
  recommendation_reason: z.string(),
  recommended_resume_track: z.enum(RESUME_TRACKS.map((t) => t.key) as [string, ...string[]]),
});

export type AiMatchResult = z.infer<typeof AiMatchSchema>;

const SYSTEM = `You are an experienced Indian financial-services recruiter assessing how well one job fits one candidate.
Be candid and specific. Base every statement only on the job text and the candidate profile provided.
Do not invent salary figures, requirements, or candidate experience. If information is missing, say it is missing.
Flag clearly when the role needs significantly more experience or seniority than the candidate has.
The interview probability is a rough estimate for prioritisation, not a prediction.`;

function profileBlock(p: MatchProfile & { headline?: string; certifications?: string[]; education?: string; summary?: string }) {
  return [
    `Headline: ${p.headline ?? ""}`,
    `Total experience: ${p.experienceYears} years`,
    p.education ? `Education: ${p.education}` : "",
    p.summary ? `Summary: ${p.summary}` : "",
    `Work history: ${(p.workHistory ?? []).map((w) => `${w.title} at ${w.company}`).join("; ")}`,
    `Skills: ${p.skills.join(", ")}`,
    p.certifications?.length ? `Certifications: ${p.certifications.join(", ")}` : "",
    `Industries: ${p.industries.join(", ")}`,
    `Open to relocation: ${p.openToRelocation ? "yes" : "no"}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function prefsBlock(prefs: MatchPrefs) {
  return [
    `Minimum salary: ₹${prefs.minMonthlySalary.toLocaleString("en-IN")}/month (₹${((prefs.minMonthlySalary * 12) / 1e5).toFixed(1)} LPA)`,
    `Preferred CTC: ₹${prefs.preferredLpaMin}–${prefs.preferredLpaMax}+ LPA`,
    `Acceptable work modes: ${prefs.workModes.join(", ")}`,
    `Preferred cities: ${prefs.preferredLocations.join(", ")}; also OK: ${prefs.additionalLocations.join(", ")}`,
    `Remote roles anywhere in India: ${prefs.remoteAllIndia ? "yes" : "no"}`,
    `International remote roles (employer abroad, open to applicants living in India): ${prefs.internationalRemote === false ? "no" : "yes"}`,
  ].join("\n");
}

function jobBlock(job: MatchInputJob) {
  const international = !!job.country && job.country !== "India";
  const converted = job.salaryRaw && /≈₹/.test(job.salaryRaw) ? ` (converted at the ECB reference rate from the advertised ${job.salaryRaw})` : "";
  const sal =
    job.salaryMaxLpa != null
      ? `${job.salaryType === "estimated" ? "ESTIMATED by the job board (not advertised)" : "Advertised"}: ₹${job.salaryMinLpa ?? "?"}–${job.salaryMaxLpa} LPA${converted}`
      : job.salaryRaw && international
        ? `Advertised in another currency, not converted: ${job.salaryRaw}`
        : "Not disclosed";
  return [
    `Title: ${job.title}`,
    `Company: ${job.companyName}${job.companyIndustry ? ` (${job.companyIndustry})` : ""}`,
    international
      ? `Location: remote, open to applicants living in India (eligible region: ${job.country}); the employer is outside India`
      : `Location: ${job.city ?? "unspecified"}; work mode: ${job.workMode}`,
    `Employment type: ${job.employmentType ?? "unknown"}`,
    `Experience required: ${job.experienceMin ?? "?"}${job.experienceMax ? `–${job.experienceMax}` : "+"} years`,
    `Salary: ${sal}`,
    `Description:\n${job.description.slice(0, 12000)}`,
  ].join("\n");
}

export async function aiMatch(
  job: MatchInputJob,
  profile: Parameters<typeof profileBlock>[0],
  prefs: MatchPrefs,
  rule: RuleMatch,
): Promise<RuleMatch & { model: string; summary: string; interviewProbability: number }> {
  const user = `<candidate_profile>\n${profileBlock(profile)}\n</candidate_profile>

<preferences>\n${prefsBlock(prefs)}\n</preferences>

<job>\n${jobBlock(job)}\n</job>

Assess this job for this candidate.`;

  const { data, model } = await structuredCall({ schema: AiMatchSchema, system: SYSTEM, user, effort: "medium", maxTokens: 8000 });
  const clamp = (v: number) => Math.max(0, Math.min(100, Number(v) || 0)) / 100;
  const fits: MatchBreakdown = {
    experience: clamp(data.fit.experience),
    skills: clamp(data.fit.skills),
    industry: clamp(data.fit.industry),
    responsibilities: clamp(data.fit.responsibilities),
    salary: clamp(data.fit.salary),
    location: clamp(data.fit.location),
  };
  const score = scoreFromFits(fits, prefs.scoringWeights);
  return {
    ...rule,
    score,
    label: labelFor(score),
    breakdown: fits,
    reasons: data.why_match.slice(0, 6),
    missingSkills: data.missing_skills.slice(0, 10),
    qualificationFit: data.qualification_fit,
    experienceGap: data.experience_gap,
    salaryAssessment: data.salary_assessment,
    recommendation: data.recommendation,
    recommendationReason: data.recommendation_reason,
    recommendedResumeTrack: data.recommended_resume_track,
    summary: data.summary,
    interviewProbability: Math.round(clamp(data.interview_probability) * 100),
    model,
  };
}
