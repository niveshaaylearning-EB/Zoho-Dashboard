import "server-only";
import { z } from "zod";
import { structuredCall, textCall } from "@/lib/ai/client";
import type { Job, Resume } from "@/db/schema";
import { skillsInText } from "@/lib/matching/vocab";
import type { Profile } from "@/lib/settings";

export async function extractResumeText(buf: Buffer, fileName: string, mime: string): Promise<string> {
  const lower = fileName.toLowerCase();
  if (mime === "application/pdf" || lower.endsWith(".pdf")) {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    const { text } = await extractText(pdf, { mergePages: true });
    return (Array.isArray(text) ? text.join("\n") : text).replace(/[ \t]+\n/g, "\n").trim();
  }
  if (lower.endsWith(".docx") || mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    const mammoth = await import("mammoth");
    const { value } = await mammoth.extractRawText({ buffer: buf });
    return value.trim();
  }
  if (lower.endsWith(".txt") || lower.endsWith(".md") || mime.startsWith("text/")) return buf.toString("utf8").trim();
  throw new Error("Unsupported file type. Upload a PDF or DOCX.");
}

const NO_FABRICATION = `Strict rules:
- Use ONLY facts present in the candidate's resume text and profile. Never invent employers, job titles, dates, degrees, certifications, metrics, tools, or responsibilities.
- You may reorder, rephrase, condense and emphasise existing facts, and mirror the job's terminology where it truthfully describes existing experience.
- If the job needs something the candidate does not have, do not claim it. Leave it out (it is reported separately as a gap).
- Never add placeholder numbers. If a metric isn't in the source, don't add one.`;

/* ------------------------------ Resume review ------------------------------ */

const ResumeReviewSchema = z.object({
  summary: z.string(),
  strengths: z.array(z.string()),
  relevant_experience: z.array(z.string()).describe("The candidate's most relevant experience, quoted or closely paraphrased from the resume"),
  weaknesses: z.array(z.string()),
  improvements: z.array(z.string()).describe("Specific, actionable edits to the resume"),
  ats_issues: z.array(z.string()).describe("Formatting/structure issues that may hurt ATS parsing"),
  best_fit_tracks: z.array(z.string()).describe("Which of: Finance Operations, Wealth Management, Customer Support, Business Operations, CRM & Sales Operations"),
});
export type ResumeReview = z.infer<typeof ResumeReviewSchema>;

export async function reviewResume(resume: Resume, profile: Profile) {
  const { data, model } = await structuredCall({
    schema: ResumeReviewSchema,
    effort: "high",
    system: `You are a senior resume reviewer for Indian financial-services and operations roles. Be specific and honest.\n${NO_FABRICATION}`,
    user: `<target_roles>Finance operations, wealth management operations, customer success, CRM & sales operations, business operations — team lead / manager level, ${profile.experienceYears}+ years.</target_roles>\n\n<resume>\n${resume.text.slice(0, 40000)}\n</resume>\n\nReview this resume.`,
  });
  return { review: data, model };
}

/* --------------------------- Resume vs job compare --------------------------- */

export function keywordGap(resumeText: string, job: Pick<Job, "title" | "description" | "skills">) {
  const jobSkills = new Set([...skillsInText(`${job.title}\n${job.description}`)]);
  const resumeSkills = new Set(skillsInText(resumeText));
  const matched = [...jobSkills].filter((s) => resumeSkills.has(s));
  const missing = [...jobSkills].filter((s) => !resumeSkills.has(s));
  // Literal tool/term keywords from the job's own skill list that the resume text never mentions.
  const literalMissing = (job.skills ?? []).filter((k) => k.length > 2 && !resumeText.toLowerCase().includes(k.toLowerCase()));
  const coverage = jobSkills.size ? Math.round((matched.length / jobSkills.size) * 100) : null;
  return { matched, missing, literalMissing: literalMissing.slice(0, 15), coverage };
}

const CompareSchema = z.object({
  fit_summary: z.string(),
  matching_keywords: z.array(z.string()),
  missing_keywords: z.array(z.string()).describe("Important job keywords absent from the resume"),
  truthful_additions: z
    .array(z.string())
    .describe("Keywords the resume could truthfully add because the resume already shows the underlying experience (explain briefly)"),
  genuine_gaps: z.array(z.string()).describe("Requirements the candidate does not appear to meet — must not be added to the resume"),
  suggestions: z.array(z.string()),
});
export type ResumeCompare = z.infer<typeof CompareSchema>;

export async function compareResumeToJob(resume: Resume, job: Job) {
  const { data, model } = await structuredCall({
    schema: CompareSchema,
    effort: "medium",
    system: `You compare a resume against a job description for ATS keyword fit and recruiter relevance.\n${NO_FABRICATION}`,
    user: `<job>\nTitle: ${job.title}\nCompany: ${job.companyName}\n${job.description.slice(0, 15000)}\n</job>\n\n<resume>\n${resume.text.slice(0, 30000)}\n</resume>`,
  });
  return { compare: data, model };
}

/* ------------------------- Tailored resume / cover letter ------------------------- */

function profileFacts(p: Profile) {
  return [
    p.fullName && `Name: ${p.fullName}`,
    p.email && `Email: ${p.email}`,
    p.phone && `Phone: ${p.phone}`,
    p.currentLocation && `Location: ${p.currentLocation}`,
    `Experience: ${p.experienceYears}+ years`,
    `Education: ${p.education}`,
    `Certifications: ${p.certifications.join("; ")}`,
    `Work history: ${p.workHistory.map((w) => `${w.title}, ${w.company}${w.period ? ` (${w.period})` : ""}`).join("; ")}`,
    `Skills: ${p.skills.join(", ")}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export async function generateTailoredResume(resume: Resume, job: Job, profile: Profile) {
  const { text, model } = await textCall({
    effort: "high",
    system: `You are an expert ATS resume writer for Indian financial-services and operations roles.
Produce a complete, ATS-friendly resume in Markdown: '# Name', contact line, '## Professional Summary', '## Core Skills' (comma-separated or bullets), '## Professional Experience' ('### Title — Company (dates)' then '- ' bullets), '## Education', '## Certifications'.
No tables, columns, images or icons. Keep it to what fits on two pages.
${NO_FABRICATION}
After the resume, add a line '---' and then '## Notes for you' listing (a) which job keywords you emphasised and (b) requirements you could NOT address truthfully.`,
    user: `<job>\nTitle: ${job.title}\nCompany: ${job.companyName}\n${job.description.slice(0, 15000)}\n</job>\n\n<candidate_profile>\n${profileFacts(profile)}\n</candidate_profile>\n\n<source_resume>\n${resume.text.slice(0, 30000)}\n</source_resume>\n\nWrite the tailored resume.`,
  });
  return { text, model };
}

export async function generateCoverLetter(resume: Resume | null, job: Job, profile: Profile) {
  const { text, model } = await textCall({
    effort: "high",
    system: `You write concise, specific cover letters (250–350 words) for Indian financial-services and operations roles.
Professional, warm, no clichés ("I am writing to express my interest"), no exaggeration.
${NO_FABRICATION}
Output plain text only: greeting, 3–4 short paragraphs, sign-off with the candidate's name if known.`,
    user: `<job>\nTitle: ${job.title}\nCompany: ${job.companyName}\nLocation: ${job.city ?? job.workMode}\n${job.description.slice(0, 12000)}\n</job>\n\n<candidate_profile>\n${profileFacts(profile)}\n</candidate_profile>\n\n${resume ? `<resume>\n${resume.text.slice(0, 25000)}\n</resume>` : ""}\n\nWrite the cover letter.`,
  });
  return { text, model };
}

/* --------------------------------- Job extraction --------------------------------- */

const JobExtractSchema = z.object({
  title: z.string(),
  company: z.string(),
  location: z.string().nullable(),
  work_mode: z.enum(["remote", "hybrid", "office", "unknown"]),
  employment_type: z.enum(["full-time", "contract", "part-time", "internship", "unknown"]),
  salary_text: z.string().nullable().describe("Salary exactly as written in the posting, or null if not stated. Never estimate."),
  experience_text: z.string().nullable().describe("Experience requirement as written, e.g. '5-8 years', or null"),
  skills: z.array(z.string()),
  responsibilities: z.array(z.string()),
  education: z.string().nullable(),
  industry: z.string().nullable(),
  deadline: z.string().nullable().describe("Application deadline as ISO date if explicitly stated, else null"),
});
export type JobExtract = z.infer<typeof JobExtractSchema>;

/** Structure a pasted job description. Only extracts — never fills in missing facts. */
export async function extractJobFromText(text: string) {
  const { data } = await structuredCall({
    schema: JobExtractSchema,
    effort: "low",
    system: "Extract structured fields from a job posting. Copy facts as written. Use null for anything not stated. Never guess salary.",
    user: `<posting>\n${text.slice(0, 30000)}\n</posting>`,
  });
  return data;
}
