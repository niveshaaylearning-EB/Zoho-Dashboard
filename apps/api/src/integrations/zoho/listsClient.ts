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

/**
 * Creates a brand-new private list seeded with the given emails — used to scope a single
 * test-send to exactly the people selected, since a Zoho email campaign always sends to an
 * entire list, not to individually-picked leads within a shared list (confirmed live: scoping
 * a test-send to "just one person" on a shared list actually emailed everyone on that list).
 * `emailids` is capped at 10 by addlistandleads; callers with more should chunk.
 */
export async function createListWithLeads(listname: string, emails: string[]): Promise<string> {
  if (env.ZOHO_MOCK) return `MOCK-LIST-${Date.now()}`;
  if (emails.length === 0 || emails.length > 10) {
    throw new Error(`createListWithLeads: expected 1-10 emails, got ${emails.length}`);
  }

  const response = await fetch(
    `${apiUrl("addlistandleads")}?${new URLSearchParams({
      resfmt: "JSON",
      listname,
      signupform: "private",
      mode: "newlist",
      emailids: emails.join(","),
    })}`,
    { method: "POST", headers: await zohoAuthHeader() },
  );
  const data = (await response.json()) as { status?: string; listkey?: string; message?: string };

  if (!response.ok || data.status !== "success" || !data.listkey) {
    throw new Error(`Zoho addlistandleads failed: ${data.message ?? response.statusText}`);
  }
  return data.listkey;
}
