import { NextResponse } from "next/server";
import Papa from "papaparse";
import { asc, desc, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { isAuthenticated } from "@/lib/auth";
import { buildBackup } from "@/lib/backup";
import { buildJobWhere, type JobFilters } from "@/lib/queries";

export const dynamic = "force-dynamic";

const stamp = () => new Date().toISOString().slice(0, 10);

/** Exports: jobs.csv (respects the Discover filters in the query string), applications.csv, backup.json (everything). */
export async function GET(req: Request, ctx: RouteContext<"/api/export/[kind]">) {
  if (!(await isAuthenticated())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { kind } = await ctx.params;
  const db = await getDb();

  if (kind === "jobs.csv") {
    const f = Object.fromEntries(new URL(req.url).searchParams) as JobFilters;
    const rows = await db
      .select({
        id: schema.jobs.id,
        title: schema.jobs.title,
        company: schema.jobs.companyName,
        city: schema.jobs.city,
        location_raw: schema.jobs.locationRaw,
        work_mode: schema.jobs.workMode,
        employment_type: schema.jobs.employmentType,
        salary_min_lpa: schema.jobs.salaryMinLpa,
        salary_max_lpa: schema.jobs.salaryMaxLpa,
        salary_type: schema.jobs.salaryType,
        salary_raw: schema.jobs.salaryRaw,
        experience_min: schema.jobs.experienceMin,
        experience_max: schema.jobs.experienceMax,
        match_score: schema.jobMatches.score,
        match_method: schema.jobMatches.method,
        recommendation: schema.jobMatches.recommendation,
        category: schema.jobs.categoryKey,
        source: schema.jobs.sourceName,
        url: schema.jobs.sourceUrl,
        posted_at: schema.jobs.postedAt,
        discovered_at: schema.jobs.discoveredAt,
        status: schema.jobs.status,
        my_status: schema.jobs.userStatus,
        notes: schema.jobs.notes,
      })
      .from(schema.jobs)
      .leftJoin(schema.jobMatches, eq(schema.jobMatches.jobId, schema.jobs.id))
      .where(buildJobWhere({ status: "all", view: "all", ...f }))
      .orderBy(desc(schema.jobs.discoveredAt), asc(schema.jobs.id));
    return csv(rows, `jobs-${stamp()}.csv`);
  }

  if (kind === "applications.csv") {
    const rows = await db.select().from(schema.applications).orderBy(asc(schema.applications.createdAt));
    return csv(rows, `applications-${stamp()}.csv`);
  }

  if (kind === "backup.json") {
    const backup = await buildBackup();
    return new NextResponse(streamed(JSON.stringify(backup)), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="career-backup-${stamp()}.json"`,
        "Cache-Control": "no-store",
      },
    });
  }
  return NextResponse.json({ error: "Unknown export" }, { status: 404 });
}

/**
 * Send the body as a stream: serverless hosts cap buffered responses (Vercel: 4.5 MB) but not streamed ones,
 * and a backup with resume files can be larger than that.
 */
function streamed(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  const CHUNK = 64 * 1024;
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(offset, offset + CHUNK));
      offset += CHUNK;
    },
  });
}

function csv(rows: Record<string, unknown>[], filename: string) {
  const data = rows.map((r) =>
    Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : Array.isArray(v) ? v.join("; ") : v])),
  );
  // BOM so Excel opens UTF-8 (₹) correctly. escapeFormulae: job text comes from outside sources, so a cell starting
  // with = + - @ is prefixed with ' and opens as text, never as a spreadsheet formula.
  return new NextResponse(streamed("﻿" + Papa.unparse(data, { escapeFormulae: true })), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" },
  });
}
