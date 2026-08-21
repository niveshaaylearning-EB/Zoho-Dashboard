import { env } from "../../config/env.js";
import { zohoAuthHeader } from "./oauthClient.js";

function apiUrl(path: string): string {
  return `https://${env.ZOHO_API_DOMAIN}/api/v1/${path}`;
}

export interface MailingList {
  listkey: string;
  listname: string;
}

/**
 * Confirmed live against the account's real Zoho Marketing Automation API:
 * POST getmailinglists returns { list_of_details: [...] }. Paginated — a single call only
 * returns the most recent ~20 lists (this bit an earlier attempt in this project to find an
 * older list by name), so this pages through with fromindex/range until a short page confirms
 * there's nothing left.
 */
export async function getMailingLists(): Promise<MailingList[]> {
  if (env.ZOHO_MOCK) {
    return [{ listkey: "MOCK-LIST-1", listname: "Mock Client List" }];
  }

  const PAGE_SIZE = 50;
  const all: MailingList[] = [];
  for (let fromindex = 1; ; fromindex += PAGE_SIZE) {
    const body = new URLSearchParams({ resfmt: "JSON", fromindex: String(fromindex), range: String(PAGE_SIZE) });
    const response = await fetch(apiUrl("getmailinglists"), {
      method: "POST",
      headers: { ...(await zohoAuthHeader()), "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    const data = (await response.json()) as { list_of_details?: MailingList[]; message?: string };

    if (!response.ok) {
      throw new Error(`Zoho getmailinglists failed: ${data.message ?? response.statusText}`);
    }

    const page = data.list_of_details ?? [];
    all.push(...page);
    if (page.length < PAGE_SIZE) break;
  }
  return all;
}
