import { env } from "../../config/env.js";
import { zohoAuthHeader } from "./oauthClient.js";

function apiUrl(path: string): string {
  return `https://${env.ZOHO_API_DOMAIN}/api/v1/${path}`;
}

export const RECIPIENT_ACTIONS = [
  "sentleads",
  "openedleads",
  "clickedleads",
  "optoutleads",
  "spamleads",
  "unopenedleads",
  "senthardbounce",
  "sentsoftbounce",
  "unsentleads",
] as const;
export type RecipientAction = (typeof RECIPIENT_ACTIONS)[number];

export interface RecipientRecord {
  leademailaddress?: string;
  leadid?: string;
  sent_time?: string;
  sentdate?: string;
  leadstatus?: string;
  firstname?: string;
  lastname?: string;
  [key: string]: unknown;
}

export async function getCampaignRecipientsData(
  campaignKey: string,
  action: RecipientAction,
): Promise<RecipientRecord[]> {
  if (env.ZOHO_MOCK) {
    return [];
  }

  const body = new URLSearchParams({ campaignkey: campaignKey, action, resfmt: "JSON" });

  const response = await fetch(apiUrl("getcampaignrecipientsdata"), {
    method: "POST",
    headers: { ...(await zohoAuthHeader()), "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = (await response.json()) as { data?: RecipientRecord[]; message?: string };

  if (!response.ok) {
    throw new Error(`Zoho getcampaignrecipientsdata failed: ${data.message ?? response.statusText}`);
  }

  return data.data ?? [];
}
