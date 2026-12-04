"use server";

import { after } from "next/server";
import { requireAuth } from "@/lib/auth";
import { createScanRun, executeScan } from "@/lib/scan";
import { fail, type ActionResult } from "@/lib/action-result";

/** Start a scan and return immediately; the scan continues after the response (polled via /api/scan/status). */
export async function startScan(): Promise<ActionResult<{ runId: number }>> {
  await requireAuth();
  try {
    const run = await createScanRun("manual");
    after(async () => {
      try {
        await executeScan(run.id);
      } catch (err) {
        console.error("[scan]", err);
      }
    });
    return { ok: true, runId: run.id };
  } catch (err) {
    return fail(err);
  }
}

export async function scanCompanyNow(companyId: number): Promise<ActionResult<{ runId: number }>> {
  await requireAuth();
  try {
    const run = await createScanRun("company");
    after(async () => {
      try {
        await executeScan(run.id, { sourceKeys: ["company_boards"], companyIds: [companyId] });
      } catch (err) {
        console.error("[scan]", err);
      }
    });
    return { ok: true, runId: run.id };
  } catch (err) {
    return fail(err);
  }
}
