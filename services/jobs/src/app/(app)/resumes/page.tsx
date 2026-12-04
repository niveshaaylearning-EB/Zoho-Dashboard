import { desc, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { aiConfigured } from "@/lib/ai/client";
import { PageHeader } from "@/components/stat-tile";
import { ResumeStudio, type DocItem, type ResumeItem } from "@/components/resumes/resume-studio";

export const metadata = { title: "Resume Studio" };

export default async function ResumesPage() {
  const db = await getDb();
  const r = schema.resumes;
  const d = schema.generatedDocuments;
  const [resumes, docs] = await Promise.all([
    db
      .select({
        id: r.id,
        name: r.name,
        track: r.track,
        fileName: r.fileName,
        isDefault: r.isDefault,
        createdAt: r.createdAt,
        analysis: r.analysis,
        textLength: sql<number>`length(${r.text})::int`,
        hasFile: sql<boolean>`${r.fileData} is not null`,
      })
      .from(r)
      .orderBy(desc(r.isDefault), desc(r.createdAt)),
    db.select({ id: d.id, kind: d.kind, title: d.title, content: d.content, createdAt: d.createdAt, jobId: d.jobId, model: d.model }).from(d).orderBy(desc(d.createdAt)).limit(200),
  ]);
  const resumeItems: ResumeItem[] = resumes.map((x) => ({ ...x, createdAt: x.createdAt.toISOString(), analysis: (x.analysis as ResumeItem["analysis"]) ?? null }));
  const docItems: DocItem[] = docs.map((x) => ({ ...x, createdAt: x.createdAt.toISOString() }));
  return (
    <>
      <PageHeader title="Resume Studio" description="Store resume versions per track, get an AI review, and manage tailored resumes and cover letters." />
      <ResumeStudio resumes={resumeItems} docs={docItems} aiReady={aiConfigured()} />
    </>
  );
}
