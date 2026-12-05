import Link from "next/link";
import { notFound } from "next/navigation";
import { desc, eq } from "drizzle-orm";
import { AlertTriangle, Bot, Building2, Calculator, ExternalLink } from "lucide-react";
import { getDb, schema } from "@/db";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ModeBadge, SalaryText, ScoreBadge, StatusPill } from "@/components/jobs/badges";
import { JobActions, NotesEditor } from "@/components/jobs/job-actions";
import { DocumentsPanel } from "@/components/jobs/documents-panel";
import { BackButton } from "@/components/shell/back-button";
import { aiConfigured } from "@/lib/ai/client";
import { getPrefs } from "@/lib/settings";
import { normalizeWeights, LABEL_TEXT } from "@/lib/matching/rules";
import { EMPLOYMENT_LABEL, ago, expText, fmtDate, freshness, placeLabel } from "@/lib/format";
import { SENIORITY_LABELS } from "@/lib/parse/job-fields";
import { estimateMonthlyInHand, formatINR, monthlyGross } from "@/lib/parse/salary";
import { RESUME_TRACKS } from "@/lib/defaults-data";

export async function generateMetadata({ params }: PageProps<"/jobs/[id]">) {
  const { id } = await params;
  const db = await getDb();
  const [j] = await db.select({ title: schema.jobs.title, company: schema.jobs.companyName }).from(schema.jobs).where(eq(schema.jobs.id, Number(id)));
  return { title: j ? `${j.title} · ${j.company}` : "Job" };
}

const BREAKDOWN_LABEL: Record<string, string> = {
  experience: "Relevant experience",
  skills: "Skills compatibility",
  industry: "Industry relevance",
  responsibilities: "Job responsibilities",
  salary: "Salary suitability",
  location: "Location / work mode",
};

export default async function JobDetailPage({ params }: PageProps<"/jobs/[id]">) {
  const { id: idStr } = await params;
  const id = Number(idStr);
  if (!Number.isInteger(id)) notFound();
  const db = await getDb();
  const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, id));
  if (!job) notFound();
  const [[match], [company], [app], saved, resumes, docs, prefs] = await Promise.all([
    db.select().from(schema.jobMatches).where(eq(schema.jobMatches.jobId, id)),
    job.companyId ? db.select().from(schema.companies).where(eq(schema.companies.id, job.companyId)) : Promise.resolve([]),
    db.select().from(schema.applications).where(eq(schema.applications.jobId, id)),
    db.select().from(schema.savedJobs).where(eq(schema.savedJobs.jobId, id)),
    db.select({ id: schema.resumes.id, name: schema.resumes.name, track: schema.resumes.track }).from(schema.resumes).orderBy(desc(schema.resumes.isDefault), desc(schema.resumes.createdAt)),
    db.select().from(schema.generatedDocuments).where(eq(schema.generatedDocuments.jobId, id)).orderBy(desc(schema.generatedDocuments.createdAt)),
    getPrefs(),
  ]);
  const weights = normalizeWeights(prefs.scoringWeights);
  const fresh = freshness(job.postedAt, job.discoveredAt);
  const initials = job.companyName
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
  const top = job.salaryMaxLpa;
  const trackLabel = RESUME_TRACKS.find((t) => t.key === match?.recommendedResumeTrack)?.label;

  return (
    <div className="space-y-4">
      <BackButton />
      <div className="flex flex-wrap items-start gap-4">
        {job.companyLogoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={job.companyLogoUrl} alt="" className="size-12 rounded-lg border bg-white object-contain p-1" referrerPolicy="no-referrer" />
        ) : (
          <div className="flex size-12 items-center justify-center rounded-lg border bg-muted text-sm font-semibold">{initials}</div>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold tracking-tight">{job.title}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
            {company ? (
              <Link href={`/companies/${company.id}`} className="inline-flex items-center gap-1 hover:text-foreground hover:underline">
                <Building2 className="size-3.5" /> {job.companyName}
              </Link>
            ) : (
              <span>{job.companyName}</span>
            )}
            <span>·</span>
            <span>{placeLabel(job, "Location not stated")}</span>
            <ModeBadge mode={job.workMode} />
            <StatusPill status={job.status} />
            {company?.isPreferred && <span className="rounded bg-primary/10 px-1.5 text-[11px] text-foreground">Preferred employer</span>}
          </div>
        </div>
        <ScoreBadge score={match?.score} method={match?.method} />
      </div>

      <JobActions jobId={job.id} applyUrl={job.applyUrl ?? job.sourceUrl} saved={saved.length > 0} userStatus={job.userStatus} tracked={Boolean(app)} />

      {match?.experienceGap && match.qualificationFit === "underqualified" && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
          <div>
            <span className="font-medium">Experience gap: </span>
            {match.experienceGap}
          </div>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
        <div className="min-w-0 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Key facts</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
                <Fact label="Salary (annual CTC)">
                  <SalaryText min={job.salaryMinLpa} max={job.salaryMaxLpa} type={job.salaryType} />
                  <div className="text-[11px] text-muted-foreground">
                    {job.salaryType === "advertised" ? "Advertised" : job.salaryType === "estimated" ? "Estimated by the job board" : "Undisclosed"}
                    {job.salaryRaw ? ` · “${job.salaryRaw.slice(0, 110)}”` : ""}
                  </div>
                </Fact>
                <Fact label="Monthly gross (est.)">{top != null ? `${formatINR(monthlyGross(job.salaryMinLpa ?? top))}–${formatINR(monthlyGross(top))}` : "—"}</Fact>
                <Fact label="Monthly in-hand (est.)">
                  {top != null && job.salaryType === "advertised" && (job.country ?? "India") === "India" ? (
                    <span title="New tax regime FY2025-26 slabs, basic = 40% of CTC, PF 12% on basic capped at ₹15,000/month, ₹2,500 professional tax. Indicative only.">
                      {formatINR(estimateMonthlyInHand(job.salaryMinLpa ?? top).monthly)}–{formatINR(estimateMonthlyInHand(top).monthly)}
                      <div className="text-[11px] text-muted-foreground">new regime; see Salary page for assumptions</div>
                    </span>
                  ) : (
                    <span className="text-muted-foreground">
                      {(job.country ?? "India") !== "India" ? "Not estimated: Indian payroll and tax rules may not apply to pay from abroad" : "Needs an advertised salary"}
                    </span>
                  )}
                </Fact>
                <Fact label="Experience required">{expText(job.experienceMin, job.experienceMax)}</Fact>
                <Fact label="Employment">{EMPLOYMENT_LABEL[job.employmentType] ?? job.employmentType}</Fact>
                <Fact label="Seniority">{SENIORITY_LABELS[job.seniority ?? "unspecified"]}</Fact>
                <Fact label="Education">{job.education ?? "Not stated"}</Fact>
                <Fact label="Date posted">
                  {job.postedAt ? fmtDate(job.postedAt) : "Not provided by source"}
                  <div className="text-[11px] text-muted-foreground">
                    {fresh.label} · {ago(job.postedAt ?? job.discoveredAt)}
                  </div>
                </Fact>
                <Fact label="Discovered">
                  {fmtDate(job.discoveredAt, true)}
                  <div className="text-[11px] text-muted-foreground">last seen {ago(job.lastSeenAt)}</div>
                </Fact>
                <Fact label="Application deadline">{job.deadlineAt ? fmtDate(job.deadlineAt) : "Not stated"}</Fact>
                <Fact label="Source">
                  <a href={job.sourceUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:underline">
                    {job.sourceName} <ExternalLink className="size-3" />
                  </a>
                </Fact>
                <Fact label="Posting status">
                  {job.status === "open" ? "Open" : "Closed / expired"}
                  {job.statusCheckedAt && <div className="text-[11px] text-muted-foreground">checked {ago(job.statusCheckedAt)}</div>}
                </Fact>
              </dl>
            </CardContent>
          </Card>

          {job.skills.length > 0 && (
            <Card size="sm">
              <CardHeader>
                <CardTitle>Required skills</CardTitle>
                <CardDescription className="text-xs">Detected in the posting</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-1.5">
                {job.skills.map((s) => (
                  <span key={s} className="rounded-md bg-muted px-2 py-0.5 text-xs">
                    {s}
                  </span>
                ))}
              </CardContent>
            </Card>
          )}

          {job.responsibilities.length > 0 && (
            <Card size="sm">
              <CardHeader>
                <CardTitle>Responsibilities</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="ml-4 list-disc space-y-1 text-sm">
                  {job.responsibilities.map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle>Job description</CardTitle>
              {(job.raw as { adzuna?: unknown; jooble?: unknown } | null)?.adzuna || (job.raw as { jooble?: unknown } | null)?.jooble ? (
                <CardDescription className="text-xs">This source only provides a snippet. Open the original posting for the full description.</CardDescription>
              ) : null}
            </CardHeader>
            <CardContent>
              {job.description ? (
                <div className="max-w-none text-sm leading-relaxed whitespace-pre-wrap">{job.description}</div>
              ) : (
                <p className="text-sm text-muted-foreground">No description provided by the source.</p>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                Match analysis
                {match && (
                  <span className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground">
                    {match.method === "ai" ? (
                      <>
                        <Bot className="size-3.5" /> AI ({match.model})
                      </>
                    ) : (
                      <>
                        <Calculator className="size-3.5" /> Rule-based
                      </>
                    )}
                  </span>
                )}
              </CardTitle>
              {match && <CardDescription className="text-xs">Analysed {ago(match.createdAt)}</CardDescription>}
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              {!match ? (
                <p className="text-muted-foreground">Not analysed yet. Use “Re-analyse with AI” from the ⋯ menu.</p>
              ) : (
                <>
                  <div>
                    <div className="flex items-baseline gap-2">
                      <span className="text-3xl font-semibold">{match.score}%</span>
                      <span className="text-muted-foreground">{LABEL_TEXT[match.label as keyof typeof LABEL_TEXT]}</span>
                    </div>
                    {match.summary && <p className="mt-2 text-muted-foreground">{match.summary}</p>}
                  </div>
                  <div className="space-y-1.5">
                    {Object.entries(BREAKDOWN_LABEL).map(([k, label]) => {
                      const fit = (match.breakdown as Record<string, number>)[k] ?? 0;
                      const w = weights[k as keyof typeof weights];
                      return (
                        <div key={k} className="text-xs">
                          <div className="flex justify-between">
                            <span>{label}</span>
                            <span className="tabular text-muted-foreground">
                              {(fit * w).toFixed(1)} / {w.toFixed(0)}
                            </span>
                          </div>
                          <div className="mt-0.5 h-1.5 rounded-full bg-muted">
                            <div className="h-full rounded-full bg-[var(--viz-series-1)]" style={{ width: `${Math.round(fit * 100)}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {match.reasons.length > 0 && (
                    <Section title="Why it matches">
                      <ul className="ml-4 list-disc space-y-0.5">{match.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
                    </Section>
                  )}
                  <Section title="Missing skills / experience">
                    {match.missingSkills.length ? (
                      <ul className="ml-4 list-disc space-y-0.5">{match.missingSkills.map((r, i) => <li key={i}>{r}</li>)}</ul>
                    ) : (
                      <span className="text-muted-foreground">None identified.</span>
                    )}
                  </Section>
                  <Section title="Qualification fit">
                    {match.qualificationFit === "underqualified"
                      ? "Underqualified"
                      : match.qualificationFit === "overqualified"
                        ? "Overqualified"
                        : match.qualificationFit === "good_fit"
                          ? "Good fit"
                          : "Not enough information"}
                    {match.experienceGap && match.qualificationFit !== "underqualified" ? ` — ${match.experienceGap}` : ""}
                  </Section>
                  <Section title="Salary suitability">{match.salaryAssessment}</Section>
                  {match.interviewProbability != null && (
                    <Section title="Interview probability (AI estimate)">
                      ~{match.interviewProbability}%{" "}
                      <span className="text-xs text-muted-foreground">— a rough AI estimate to help prioritise, not a prediction.</span>
                    </Section>
                  )}
                  <Section title="Should you apply?">
                    <span className="font-medium">{match.recommendation === "apply" ? "Yes — apply" : match.recommendation === "consider" ? "Consider" : "Probably skip"}</span>
                    {match.recommendationReason && <span className="text-muted-foreground"> — {match.recommendationReason}</span>}
                  </Section>
                  {trackLabel && <Section title="Recommended resume version">{trackLabel}</Section>}
                </>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Resume & cover letter</CardTitle>
              <CardDescription className="text-xs">Generated from your real experience only — nothing is invented.</CardDescription>
            </CardHeader>
            <CardContent>
              <DocumentsPanel
                jobId={job.id}
                resumes={resumes}
                recommendedTrack={match?.recommendedResumeTrack ?? null}
                aiReady={aiConfigured()}
                docs={docs.map((d) => ({ id: d.id, kind: d.kind, title: d.title, content: d.content, createdAt: d.createdAt.toISOString() }))}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Notes</CardTitle>
              {app && (
                <CardDescription className="text-xs">
                  In tracker at stage <Link href={`/tracker?app=${app.id}`} className="underline">{app.stage.replace(/_/g, " ")}</Link>
                </CardDescription>
              )}
            </CardHeader>
            <CardContent>
              <NotesEditor jobId={job.id} initial={job.notes ?? ""} />
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-0.5 text-xs font-medium text-muted-foreground">{title}</div>
      <div>{children}</div>
    </div>
  );
}
