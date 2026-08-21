import { Queue } from "bullmq";
import { env } from "../config/env.js";
import { getRedisConnection } from "./connection.js";

export const WHATSAPP_QUEUE_NAME = "whatsapp-send-batch";

export interface WhatsAppBatchJobData {
  batchId: string;
}

let queue: Queue<WhatsAppBatchJobData> | null = null;

/**
 * The queue's `limiter` is what actually paces calls against Zoho's Journey
 * trigger rate limit — callers enqueue every batch immediately and BullMQ
 * spreads the processing out.
 */
export function getWhatsAppQueue(): Queue<WhatsAppBatchJobData> {
  if (!queue) {
    queue = new Queue<WhatsAppBatchJobData>(WHATSAPP_QUEUE_NAME, {
      connection: getRedisConnection(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 5000 },
        removeOnComplete: { age: 7 * 24 * 60 * 60 },
        removeOnFail: { age: 30 * 24 * 60 * 60 },
      },
    });
  }
  return queue;
}

export async function enqueueWhatsAppBatch(batchId: string): Promise<void> {
  await getWhatsAppQueue().add(
    "send-batch",
    { batchId },
    { jobId: batchId }, // idempotent: re-enqueuing the same batch id is a no-op
  );
}

export function whatsappQueueLimiter() {
  return { max: env.WHATSAPP_RATE_LIMIT_PER_5MIN, duration: 5 * 60 * 1000 };
}
