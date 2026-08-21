import { db, auditLogs } from "@crm/db";
import { JOB_STATUS_TRANSITIONS, type JobStatus } from "@crm/shared";
import { HttpError } from "../lib/asyncHandler.js";

export function assertTransition(from: JobStatus, to: JobStatus) {
  if (from === to) return; // re-running a step (e.g. re-validating) is idempotent, not a transition.
  const allowed = JOB_STATUS_TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    throw new HttpError(409, `Cannot move job from ${from} to ${to}`);
  }
}

export function generateJobCode(communicationType: string): string {
  const slug = communicationType.replace(/[^a-zA-Z0-9]+/g, "-").toUpperCase().slice(0, 24);
  const suffix = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `JOB-${slug}-${suffix}`;
}

export async function logAudit(params: {
  userId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  details?: unknown;
}) {
  await db.insert(auditLogs).values({
    userId: params.userId ?? null,
    action: params.action,
    entityType: params.entityType,
    entityId: params.entityId,
    details: params.details ?? null,
  });
}
