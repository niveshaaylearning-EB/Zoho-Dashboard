import { env } from "../../config/env.js";
import { zohoAuthHeader } from "./oauthClient.js";

function apiUrl(path: string): string {
  return `https://${env.ZOHO_API_DOMAIN}/api/v1/${path}`;
}

export interface Lead {
  email: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
}

/** Confirmed live: leads (contacts) currently on a given Zoho mailing list. */
export async function getLeads(listKey: string): Promise<Lead[]> {
  if (env.ZOHO_MOCK) {
    return [{ email: "mock-lead@example.com", firstName: "Mock", lastName: "Lead" }];
  }

  const response = await fetch(`${apiUrl("getleads")}?${new URLSearchParams({ listkey: listKey, resfmt: "JSON" })}`, {
    method: "GET",
    headers: await zohoAuthHeader(),
  });
  const data = (await response.json()) as {
    list_of_details?: Array<{ contact_email: string; firstname?: string; lastname?: string; phone?: string }>;
    message?: string;
  };

  if (!response.ok) {
    throw new Error(`Zoho getLeads failed: ${data.message ?? response.statusText}`);
  }

  return (data.list_of_details ?? [])
    .filter((l) => l.contact_email)
    .map((l) => ({ email: l.contact_email, firstName: l.firstname, lastName: l.lastname, phone: l.phone }));
}
