import { NextResponse, type NextRequest } from "next/server";
import { cronAuthorized } from "@/lib/cron-auth";
import { createScanRun, executeScan, ScanInProgressError } from "@/lib/scan";
import { getPrefs } from "@/lib/settings";

export const dynamic = "force-dynamic";
// A full scan (several APIs + AI analysis) can take minutes. Raise to your plan's limit.
export const maxDuration = 300;

/** External/Vercel cron trigger: GET /api/cron/scan with `Authorization: Bearer $CRON_SECRET`. */
export async function GET(req: NextRequest) {
  if (!cronAuthorized(req.headers.get("authorization"))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const prefs = await getPrefs();
  if (!prefs.schedulerEnabled && req.nextUrl.searchParams.get("force") !== "1") {
    return NextResponse.json({ skipped: true, reason: "Scheduled scans are turned off in Settings." });
  }
  try {
    const run = await createScanRun("cron");
    const result = await executeScan(run.id);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof ScanInProgressError) return NextResponse.json({ skipped: true, reason: err.message }, { status: 409 });
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
