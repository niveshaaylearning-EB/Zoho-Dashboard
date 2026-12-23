import { Worker, type Job } from "bullmq";
import { eq } from "drizzle-orm";
import { db, whatsappSendBatches, communicationJobs } from "@crm/db";
import { getRedisConnection } from "./connection.js";
import { WHATSAPP_QUEUE_NAME, whatsappQueueLimiter, type WhatsAppBatchJobData } from "./whatsappQueue.js";
import { whatsappAdapter } from "../integrations/whatsapp/whatsappAdapter.js";
import { withoutWhatsAppOptOuts } from "../services/suppressionZoho.js";

async function processBatch(job: Job<WhatsAppBatchJobData>): Promise<void> {
  const [batch] = await db.select().from(whatsappSendBatches).where(eq(whatsappSendBatches.id, job.data.batchId));
  if (!batch) throw new Error(`WhatsApp batch ${job.data.batchId} not found`);

  await db
    .update(whatsappSendBatches)
    .set({ status: "PROCESSING" })
    .where(eq(whatsappSendBatches.id, batch.id));

  // Suppression List, checked again just before sending: a batch can wait in the queue for a
  // while, and anyone added to the list since then gets nothing either.
  const { allowed, suppressed } = await withoutWhatsAppOptOuts(batch.leadEmails as string[]);
  if (suppressed.length) console.log(`[whatsapp] batch ${batch.id}: ${suppressed.length} left out (Suppression List)`);
  const result = allowed.length
    ? await whatsappAdapter.send({
        journeyKey: batch.journeyKey,
        triggerKey: batch.triggerKey,
        listKey: batch.listKey,
        leadEmails: allowed,
      })
    : { triggeredLeads: [], alreadyTriggered: [], ignoredLeads: [] };

  await db
    .update(whatsappSendBatches)
    .set({
      status: "DONE",
      triggeredLeads: result.triggeredLeads,
      alreadyTriggered: result.alreadyTriggered,
      ignoredLeads: result.ignoredLeads,
      processedAt: new Date(),
    })
    .where(eq(whatsappSendBatches.id, batch.id));

  await maybeFinalizeJobStatus(batch.jobId);
}

/** Once every batch for a job is terminal, flip the job's overall status (WhatsApp-only jobs only). */
async function maybeFinalizeJobStatus(jobId: string): Promise<void> {
  const [job] = await db.select().from(communicationJobs).where(eq(communicationJobs.id, jobId));
  if (!job) return;
  const channels = job.channels as string[];
  if (channels.length !== 1 || channels[0] !== "WHATSAPP") return;
  if (job.status !== "SENDING") return;

  const batches = await db.select().from(whatsappSendBatches).where(eq(whatsappSendBatches.jobId, jobId));
  const pending = batches.filter((b) => b.status === "PENDING" || b.status === "PROCESSING");
  if (pending.length > 0) return;

  const anyFailed = batches.some((b) => b.status === "FAILED");
  await db
    .update(communicationJobs)
    .set({ status: anyFailed ? "PARTIALLY_FAILED" : "SENT", updatedAt: new Date() })
    .where(eq(communicationJobs.id, jobId));
}

export function startWhatsAppWorker(): Worker<WhatsAppBatchJobData> {
  const worker = new Worker<WhatsAppBatchJobData>(WHATSAPP_QUEUE_NAME, processBatch, {
    connection: getRedisConnection(),
    limiter: whatsappQueueLimiter(),
    concurrency: 1,
  });

  worker.on("failed", async (job, err) => {
    if (!job) return;
    // BullMQ fires "failed" on every failed attempt, not only once retries are
    // exhausted — only mark the batch terminally FAILED (and check job
    // completion) once no more attempts will run.
    const attemptsAllowed = job.opts.attempts ?? 1;
    if (job.attemptsMade < attemptsAllowed) return;

    await db
      .update(whatsappSendBatches)
      .set({ status: "FAILED", errorMessage: err.message, processedAt: new Date() })
      .where(eq(whatsappSendBatches.id, job.data.batchId));

    const [batch] = await db.select().from(whatsappSendBatches).where(eq(whatsappSendBatches.id, job.data.batchId));
    if (batch) await maybeFinalizeJobStatus(batch.jobId);
  });

  return worker;
}
