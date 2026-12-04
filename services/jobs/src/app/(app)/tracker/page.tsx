import { Suspense } from "react";
import Link from "next/link";
import { asc, desc, eq, inArray } from "drizzle-orm";
import { Download } from "lucide-react";
import { getDb, schema } from "@/db";
import { PageHeader } from "@/components/stat-tile";
import { Button } from "@/components/ui/button";
import { Tracker } from "@/components/tracker/tracker";
import type { AppRow } from "@/components/tracker/application-dialog";

export const metadata = { title: "Application Tracker" };

export default async function TrackerPage() {
  const db = await getDb();
  const apps = await db
    .select({ a: schema.applications, score: schema.jobMatches.score })
    .from(schema.applications)
    .leftJoin(schema.jobMatches, eq(schema.jobMatches.jobId, schema.applications.jobId))
    .orderBy(desc(schema.applications.sortOrder));
  const ids = apps.map((r) => r.a.id);
  const ivs = ids.length ? await db.select().from(schema.interviews).where(inArray(schema.interviews.applicationId, ids)).orderBy(asc(schema.interviews.scheduledAt)) : [];
  const resumes = await db.select({ id: schema.resumes.id, name: schema.resumes.name }).from(schema.resumes).orderBy(desc(schema.resumes.createdAt));
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  const rows: AppRow[] = apps.map(({ a, score }) => ({
    id: a.id,
    jobId: a.jobId,
    companyName: a.companyName,
    position: a.position,
    stage: a.stage,
    appliedAt: iso(a.appliedAt),
    source: a.source,
    jobUrl: a.jobUrl,
    salaryOffered: a.salaryOffered,
    recruiterName: a.recruiterName,
    recruiterEmail: a.recruiterEmail,
    recruiterPhone: a.recruiterPhone,
    nextFollowUpAt: iso(a.nextFollowUpAt),
    notes: a.notes,
    resumeId: a.resumeId,
    resumeVersion: a.resumeVersion,
    sortOrder: a.sortOrder,
    score,
    interviews: ivs
      .filter((i) => i.applicationId === a.id)
      .map((i) => ({
        id: i.id,
        scheduledAt: i.scheduledAt.toISOString(),
        round: i.round,
        mode: i.mode,
        locationOrLink: i.locationOrLink,
        interviewer: i.interviewer,
        notes: i.notes,
        outcome: i.outcome,
      })),
  }));
  return (
    <>
      <PageHeader
        title="Application Tracker"
        description="Drag cards between stages. Follow-up and interview reminders are sent automatically."
        actions={
          <Button variant="ghost" size="sm" render={<Link href="/api/export/applications.csv" prefetch={false} />}>
            <Download /> Export CSV
          </Button>
        }
      />
      <Suspense>
        <Tracker apps={rows} resumes={resumes} />
      </Suspense>
    </>
  );
}
