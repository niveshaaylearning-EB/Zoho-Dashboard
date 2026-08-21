import { env } from "../../config/env.js";
import { zohoAuthHeader } from "./oauthClient.js";
import { getDefaultTopicId } from "./topicsClient.js";

function apiUrl(path: string): string {
  return `https://${env.ZOHO_API_DOMAIN}/api/v1/${path}`;
}

export interface CreateCampaignParams {
  campaignName: string;
  subject: string;
  fromEmail?: string;
  fromName?: string;
  listKey: string;
  /**
   * Zoho's documented createCampaign call takes a `content_url` pointing at
   * hosted HTML rather than an inline HTML body. If this account's setup
   * needs inline content instead, that must be confirmed against the
   * account's actual API access before go-live (spec Section 10's caution
   * applies here too — do not assume, verify first).
   */
  contentUrl: string;
}

export interface CreateCampaignResult {
  campaignKey: string;
  raw: unknown;
}

export async function createCampaign(params: CreateCampaignParams): Promise<CreateCampaignResult> {
  if (env.ZOHO_MOCK) {
    return {
      campaignKey: `MOCK-${Date.now()}`,
      raw: { message: "Campaign created successfully (mock)", code: "200" },
    };
  }

  // topicId is genuinely mandatory on this account despite not being surfaced
  // in the campaign-creation UI — confirmed live (code 7009 "Topic id is
  // invalid" once present vs. code 903 "Mandatory Fields are not found" when
  // absent). See getDefaultTopicId for how it's resolved.
  const topicId = await getDefaultTopicId();

  const body = new URLSearchParams({
    campaignname: params.campaignName,
    from_email: params.fromEmail || env.ZOHO_FROM_EMAIL,
    from_name: params.fromName || env.ZOHO_FROM_NAME,
    subject: params.subject,
    list_details: JSON.stringify({ [params.listKey]: [] }),
    content_url: params.contentUrl,
    topicId,
    resfmt: "json",
  });

  const response = await fetch(apiUrl("createCampaign"), {
    method: "POST",
    headers: { ...(await zohoAuthHeader()), "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = (await response.json()) as { campaignKey?: string; message?: string; code?: string };

  if (!response.ok || !data.campaignKey) {
    throw new Error(`Zoho createCampaign failed: ${data.message ?? response.statusText}`);
  }

  return { campaignKey: data.campaignKey, raw: data };
}

export interface ScheduleCampaignParams {
  campaignKey: string;
  /** YYYY-MM-DD */
  sendDate: string;
  /** HH:mm, 24-hour */
  sendTime: string;
  /** Recipient timezone, e.g. Asia/Kolkata */
  timezone: string;
}

export interface ScheduleCampaignResult {
  status: string;
  raw: unknown;
}

export async function scheduleCampaign(params: ScheduleCampaignParams): Promise<ScheduleCampaignResult> {
  if (env.ZOHO_MOCK) {
    return { status: "ScheduledAfterReviewed", raw: { message: "Success (mock)", code: "200" } };
  }

  const [year, month, day] = params.sendDate.split("-");
  const [hour24, minute] = params.sendTime.split(":").map((v) => parseInt(v, 10));
  const amPm = hour24 >= 12 ? "PM" : "AM";
  const hour12 = ((hour24 % 12) || 12).toString();

  const body = new URLSearchParams({
    campaignkey: params.campaignKey,
    scheduledate: `${month}/${day}/${year}`,
    schedulehour: hour12,
    scheduleminute: String(minute).padStart(2, "0"),
    am_pm: amPm,
    sendingTZ: params.timezone,
    resfmt: "json",
  });

  const response = await fetch(apiUrl("sendcampaign?isschedule=true"), {
    method: "POST",
    headers: { ...(await zohoAuthHeader()), "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = (await response.json()) as { campaign_status?: string; message?: string; code?: string };

  if (!response.ok) {
    throw new Error(`Zoho scheduleCampaign failed: ${data.message ?? response.statusText}`);
  }

  return { status: data.campaign_status ?? "UNKNOWN", raw: data };
}

/** Confirmed live: only safe/meaningful for campaigns that haven't been sent yet (e.g. cancelling a SCHEDULED job). */
export async function deleteCampaign(campaignKey: string): Promise<void> {
  if (env.ZOHO_MOCK) return;

  const response = await fetch(apiUrl("deletecampaign"), {
    method: "POST",
    headers: { ...(await zohoAuthHeader()), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ campaignkey: campaignKey, resfmt: "JSON" }),
  });
  const data = (await response.json()) as { message?: string; status?: string };

  if (!response.ok || data.status !== "success") {
    throw new Error(`Zoho deleteCampaign failed: ${data.message ?? response.statusText}`);
  }
}
