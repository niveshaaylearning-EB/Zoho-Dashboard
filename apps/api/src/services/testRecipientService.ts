import { eq } from "drizzle-orm";
import { db, testRecipients } from "@crm/db";
import { subscribeLeadToList, unsubscribeLeadFromList } from "../integrations/zoho/subscribeClient.js";
import { TEST_RECIPIENTS_ZOHO_LIST_KEY } from "../config/canonicalZohoLists.js";

export interface TestRecipientInput {
  name: string;
  email: string;
  phone: string;
}

export async function listTestRecipients() {
  return db.select().from(testRecipients).orderBy(testRecipients.createdAt);
}

/** Adds a test recipient locally and keeps the dedicated Zoho "Test Recipients" list in sync. */
export async function addTestRecipient(input: TestRecipientInput) {
  const [firstName] = input.name.trim().split(/\s+/);
  await subscribeLeadToList(TEST_RECIPIENTS_ZOHO_LIST_KEY, { email: input.email, firstName, mobile: input.phone });
  const [created] = await db.insert(testRecipients).values(input).returning();
  return created;
}

export async function updateTestRecipient(id: string, input: TestRecipientInput) {
  const [existing] = await db.select().from(testRecipients).where(eq(testRecipients.id, id));
  if (!existing) return null;

  if (existing.email !== input.email) {
    await unsubscribeLeadFromList(TEST_RECIPIENTS_ZOHO_LIST_KEY, existing.email).catch(() => {});
  }
  const [firstName] = input.name.trim().split(/\s+/);
  await subscribeLeadToList(TEST_RECIPIENTS_ZOHO_LIST_KEY, { email: input.email, firstName, mobile: input.phone });

  const [updated] = await db.update(testRecipients).set(input).where(eq(testRecipients.id, id)).returning();
  return updated;
}

export async function removeTestRecipient(id: string) {
  const [existing] = await db.select().from(testRecipients).where(eq(testRecipients.id, id));
  if (!existing) return null;
  await unsubscribeLeadFromList(TEST_RECIPIENTS_ZOHO_LIST_KEY, existing.email).catch(() => {});
  await db.delete(testRecipients).where(eq(testRecipients.id, id));
  return existing;
}
