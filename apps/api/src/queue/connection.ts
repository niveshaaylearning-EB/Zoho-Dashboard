import { Redis } from "ioredis";
import { env } from "../config/env.js";

let connection: Redis | null = null;

/** Shared connection reused by the queue and worker (BullMQ requirement). Null if REDIS_URL isn't set. */
export function getRedisConnection(): Redis {
  if (!env.REDIS_URL) {
    throw new Error("REDIS_URL is not configured — WhatsApp batch sending needs a Redis connection (e.g. Upstash).");
  }
  if (!connection) {
    connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  }
  return connection;
}

export async function closeRedisConnection(): Promise<void> {
  if (connection) {
    await connection.quit();
    connection = null;
  }
}
