import { env } from "../../config/env.js";
import { zohoAuthHeader } from "./oauthClient.js";

function apiUrl(path: string): string {
  return `https://${env.ZOHO_API_DOMAIN}/api/v1/${path}`;
}

export interface Journey {
  journeyKey: string;
  triggerKey: string;
  journeyName: string;
}

/**
 * Confirmed live: this is the only reliable, publicly-documented way to send
 * WhatsApp via this Zoho account — there is no direct WhatsApp send API.
 * Instead, a Journey is built once in Zoho's UI per template (Open Trigger ->
 * Send WhatsApp action, published/active), and triggering that journey here
 * causes Zoho's own engine to send the WhatsApp message internally.
 */
export async function getOpenJourneys(): Promise<Journey[]> {
  const response = await fetch(
    `${apiUrl("journeys")}?details=${encodeURIComponent(
      JSON.stringify({ page: "1", limit: "50", sort_order: "asc", user: "all", trigger_type: "open" }),
    )}`,
    { method: "GET", headers: await zohoAuthHeader() },
  );
  const data = (await response.json()) as {
    journeys?: Array<{ journey_key: string; trigger_key: string; journey_name: string }>;
    message?: string;
  };

  if (!response.ok) {
    throw new Error(`Zoho getOpenJourneys failed: ${data.message ?? response.statusText}`);
  }

  return (data.journeys ?? []).map((j) => ({
    journeyKey: j.journey_key,
    triggerKey: j.trigger_key,
    journeyName: j.journey_name,
  }));
}

export interface TriggerJourneyParams {
  journeyKey: string;
  triggerKey: string;
  listKey: string;
  /** One or more lead emails already present on `listKey` in Zoho. Max 200 per call (Zoho limit). */
  leadEmails: string[];
}

export interface TriggerJourneyResult {
  triggeredLeads: string[];
  alreadyTriggered: string[];
  ignoredLeads: string[];
  raw: unknown;
}

export async function triggerJourney(params: TriggerJourneyParams): Promise<TriggerJourneyResult> {
  // journeyKey goes in the URL path; triggerKey goes inside the `details` body.
  // Mixing these up produces a misleading "Invalid Journey key" error.
  const response = await fetch(`${apiUrl("journeys")}/${params.journeyKey}/action/trigger`, {
    method: "POST",
    headers: { ...(await zohoAuthHeader()), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      details: JSON.stringify({
        lead_email: params.leadEmails.join(","),
        triggerkey: params.triggerKey,
        listkey: params.listKey,
      }),
    }),
  });
  const data = (await response.json()) as {
    status?: string;
    message?: string;
    triggered_leads?: string[];
    already_triggered?: string[];
    ignored_leads?: string[];
  };

  if (!response.ok || data.status !== "success") {
    throw new Error(`Zoho triggerJourney failed: ${data.message ?? response.statusText}`);
  }

  return {
    triggeredLeads: data.triggered_leads ?? [],
    alreadyTriggered: data.already_triggered ?? [],
    ignoredLeads: data.ignored_leads ?? [],
    raw: data,
  };
}
