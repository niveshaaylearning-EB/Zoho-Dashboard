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

/**
 * Every active lead on a list, page by page (getleads with status / fromindex / range — Zoho's
 * documented paging). Pages are followed until Zoho returns an empty page (or only leads already
 * seen), so a smaller page size on Zoho's side can't cut the list short. `beforeCall` runs before
 * each request (rate limiting).
 */
export async function getAllActiveLeads(listKey: string, beforeCall: () => Promise<void> = async () => {}): Promise<Lead[]> {
  if (env.ZOHO_MOCK) return getLeads(listKey);
  const RANGE = 200;
  const all: Lead[] = [];
  const seen = new Set<string>();
  for (let fromindex = 1, pages = 0; pages < 2000; pages++) {
    await beforeCall();
    const response = await fetch(
      `${apiUrl("getleads")}?${new URLSearchParams({ listkey: listKey, resfmt: "JSON", status: "active", fromindex: String(fromindex), range: String(RANGE) })}`,
      { method: "GET", headers: await zohoAuthHeader() },
    );
    const data = (await response.json()) as {
      list_of_details?: Array<{ contact_email: string; firstname?: string; lastname?: string; phone?: string }>;
      message?: string;
    };
    if (!response.ok) throw new Error(`Zoho getleads failed: ${data.message ?? response.statusText}`);
    const page = (data.list_of_details ?? []).filter((l) => l.contact_email);
    let fresh = 0;
    for (const l of page) {
      const key = l.contact_email.trim().toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      fresh++;
      all.push({ email: l.contact_email, firstName: l.firstname, lastName: l.lastname, phone: l.phone });
    }
    if (page.length === 0 || fresh === 0) break;
    fromindex += page.length;
  }
  return all;
}
