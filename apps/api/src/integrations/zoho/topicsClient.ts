import { env } from "../../config/env.js";
import { zohoAuthHeader } from "./oauthClient.js";

function apiUrl(path: string): string {
  return `https://${env.ZOHO_API_DOMAIN}/api/v1/${path}`;
}

export interface Topic {
  topicId: string;
  topicName: string;
  primaryList?: number;
}

let cachedDefaultTopicId: string | null = null;

/**
 * Confirmed live: `topicId` is a genuinely mandatory field on createCampaign
 * for this account (undocumented as such in Zoho's public parameter table
 * text, though the raw table markup does mark it with the same asterisk as
 * the other mandatory fields). GET /api/v1/topics returns this account's
 * topic(s) — most accounts have exactly one ("default"/similar).
 */
export async function getTopics(): Promise<Topic[]> {
  const response = await fetch(`${apiUrl("topics")}?details={from_index:0,range:20}`, {
    method: "GET",
    headers: await zohoAuthHeader(),
  });
  const data = (await response.json()) as { topicDetails?: Topic[]; message?: string };

  if (!response.ok) {
    throw new Error(`Zoho getTopics failed: ${data.message ?? response.statusText}`);
  }

  return data.topicDetails ?? [];
}

/**
 * Resolves the topicId to use for campaign creation: an explicit
 * ZOHO_DEFAULT_TOPIC_ID override if configured, otherwise the account's
 * first topic (cached after the first successful lookup).
 */
export async function getDefaultTopicId(): Promise<string> {
  if (env.ZOHO_DEFAULT_TOPIC_ID) return env.ZOHO_DEFAULT_TOPIC_ID;
  if (cachedDefaultTopicId) return cachedDefaultTopicId;

  const topics = await getTopics();
  if (topics.length === 0) {
    throw new Error("No Zoho Marketing Automation topics found for this account, and ZOHO_DEFAULT_TOPIC_ID is not set");
  }
  cachedDefaultTopicId = topics[0].topicId;
  return cachedDefaultTopicId;
}
