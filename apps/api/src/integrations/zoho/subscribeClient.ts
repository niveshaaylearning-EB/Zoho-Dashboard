import { env } from "../../config/env.js";
import { zohoAuthHeader } from "./oauthClient.js";

export interface SubscribeLead {
  email: string;
  firstName?: string;
  lastName?: string;
  mobile?: string;
}

/**
 * Confirmed live against the account's real API: POST /api/v1/json/listsubscribe with a JSON
 * leadinfo (as a form-encoded param, not a JSON body). For a brand-new lead on a public list,
 * Zoho sends a double opt-in confirmation email instead of subscribing immediately — fine for
 * genuine marketing sign-ups, wrong for bulk-adding known existing clients. For a lead that's
 * already on the list, Zoho updates it directly ("any additional information will be updated
 * in the existing lead") with no confirmation step — verified by round-tripping a real contact's
 * own mobile number and confirming the success response. Only call this for contacts you intend
 * to actually add/update in Zoho.
 */
export async function subscribeLeadToList(listKey: string, lead: SubscribeLead): Promise<{ status: string; message: string }> {
  if (env.ZOHO_MOCK) {
    return { status: "success", message: "mocked" };
  }

  const leadinfo: Record<string, string> = { "Lead Email": lead.email };
  if (lead.firstName) leadinfo["First Name"] = lead.firstName;
  if (lead.lastName) leadinfo["Last Name"] = lead.lastName;
  if (lead.mobile) leadinfo["Mobile"] = lead.mobile;

  const url = `https://${env.ZOHO_API_DOMAIN}/api/v1/json/listsubscribe?${new URLSearchParams({
    listkey: listKey,
    resfmt: "JSON",
    leadinfo: JSON.stringify(leadinfo),
  })}`;

  const response = await fetch(url, { method: "POST", headers: await zohoAuthHeader() });
  const data = (await response.json()) as { status?: string; message?: string; code?: string };

  if (!response.ok || data.status === "error") {
    throw new Error(`Zoho listsubscribe failed for ${lead.email}: ${data.message ?? response.statusText}`);
  }

  return { status: data.status ?? "unknown", message: data.message ?? "" };
}

/** Removes a lead from a list — used when a test recipient is deleted from our own list. */
export async function unsubscribeLeadFromList(listKey: string, email: string): Promise<{ status: string; message: string }> {
  if (env.ZOHO_MOCK) {
    return { status: "success", message: "mocked" };
  }

  const url = `https://${env.ZOHO_API_DOMAIN}/api/v1/json/listunsubscribe?${new URLSearchParams({
    listkey: listKey,
    resfmt: "JSON",
    leadinfo: JSON.stringify({ "Lead Email": email }),
  })}`;

  const response = await fetch(url, { method: "POST", headers: await zohoAuthHeader() });
  const data = (await response.json()) as { status?: string; message?: string };

  if (!response.ok || data.status === "error") {
    throw new Error(`Zoho listunsubscribe failed for ${email}: ${data.message ?? response.statusText}`);
  }

  return { status: data.status ?? "unknown", message: data.message ?? "" };
}
