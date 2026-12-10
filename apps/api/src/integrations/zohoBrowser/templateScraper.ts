/// <reference lib="dom" />
import type { Page } from "playwright";
import { env } from "../../config/env.js";

function libraryListUrl(): string {
  return `https://ma.zoho.in/ma/newui/org${env.ZOHO_MA_ORG_ID}#/portal/ws/0/library/email-templates/list`;
}

export interface ZohoFolder {
  folderId: string;
  folderName: string;
}

export interface ZohoTemplate {
  tmplId: string;
  tmplName: string;
  folderId: string | null;
  contentType: string;
}

interface RawFolderResponse {
  folders?: Array<{ folder_id: string; folder_name: string }>;
}

interface RawTemplateListResponse {
  templates?: Array<{ tmpl_id: string; tmpl_name: string; folder_id?: string; content_type: string }>;
  total_count?: number;
}

/**
 * Confirmed live this session: the template grid paginates (30 per page) and only fetches
 * subsequent pages on a real mouse-wheel scroll — a programmatic scrollTop set is not enough,
 * and the raw API can't be called directly (CSRF-rejects fetch(), redirects top-level nav to
 * the public marketing site). This reload + real-scroll dance is the proven-working sequence.
 */
export async function listFoldersAndTemplates(
  page: Page,
): Promise<{ folders: ZohoFolder[]; templates: ZohoTemplate[] }> {
  const listResponses: string[] = [];
  const folderResponses: string[] = [];

  const handler = (res: { url: () => string; text: () => Promise<string> }) => {
    const url = res.url();
    if (url.includes("getsavedtemplates")) {
      res.text().then((b) => listResponses.push(b)).catch(() => {});
    }
    if (url.endsWith("/folder") || url.includes("/folder?")) {
      res.text().then((b) => folderResponses.push(b)).catch(() => {});
    }
  };
  page.on("response", handler);

  try {
    // Zoho's page keeps polling its server, so "networkidle" can never be reached (every sync timed out
    // after 30 s): wait for the page itself, then give the template grid time to fetch its first page.
    await page.goto(libraryListUrl(), { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForTimeout(10_000);

    // The folder filter is a UI preference that persists across reloads/sessions (confirmed
    // live: it stayed stuck on whatever folder was last browsed, silently limiting every sync
    // to that one folder's templates) — force it back to "All Folders" before scraping.
    const maFrame = page.frames().find((f) => f.url().startsWith("https://crmplus.zoho.in/ma/newui/")) ?? page.mainFrame();
    const folderFilterTrigger = maFrame.locator(".mh-folder-filter").first();
    if (await folderFilterTrigger.count() > 0) {
      await folderFilterTrigger.click();
      await page.waitForTimeout(500);
      await maFrame.locator("text=All Folders").first().click();
      await page.waitForTimeout(1500);
    }

    await page.mouse.move(700, 500);
    for (let i = 0; i < 6; i++) {
      await page.mouse.wheel(0, 1500);
      await page.waitForTimeout(1500);
    }
  } finally {
    page.off("response", handler);
  }

  const mergedTemplates = new Map<string, ZohoTemplate>();
  for (const body of listResponses) {
    try {
      const parsed = JSON.parse(body) as RawTemplateListResponse;
      for (const t of parsed.templates ?? []) {
        mergedTemplates.set(t.tmpl_id, {
          tmplId: t.tmpl_id,
          tmplName: t.tmpl_name,
          folderId: t.folder_id ?? null,
          contentType: t.content_type,
        });
      }
    } catch {
      // ignore unparseable response
    }
  }

  let folders: ZohoFolder[] = [];
  const lastFolderBody = folderResponses[folderResponses.length - 1];
  if (lastFolderBody) {
    try {
      const parsed = JSON.parse(lastFolderBody) as RawFolderResponse;
      folders = (parsed.folders ?? [])
        .filter((f) => f.folder_id !== "all" && f.folder_id !== "unclassified")
        .map((f) => ({ folderId: f.folder_id, folderName: f.folder_name }));
    } catch {
      // ignore
    }
  }

  return { folders, templates: [...mergedTemplates.values()] };
}

/**
 * Extracts a template's real rendered HTML by injecting a hidden iframe pointing at Zoho's
 * legacy TemplatePreviewAction.do (the only endpoint that returns real content for
 * content_type "html_editor" templates) — confirmed live this session. Returns null for
 * templates that report "No content has been configured for this template" (the account's
 * `content_type: "html_template_editor"` templates all hit this — separate mechanism, not
 * handled here) or on any load failure.
 *
 * Uses the crmplus.zoho.in domain, not ma.zoho.in — confirmed live: since Zoho folded
 * Marketing Automation into CRM Plus, the parent page is served from crmplus.zoho.in, and an
 * iframe pointed at the old ma.zoho.in domain is now genuinely cross-origin, so the browser
 * blocks contentDocument access entirely (same-origin policy) even though the iframe itself
 * loads fine. The same legacy action exists under crmplus.zoho.in, keeping this same-origin.
 */
export async function extractTemplateContent(page: Page, tmplId: string): Promise<string | null> {
  const html = await page.evaluate(
    async ({ tmplId, orgId }) => {
      const url = `https://crmplus.zoho.in/ma/org${orgId}/TemplatePreviewAction.do?mode=TmplPreview&tmplType=ST&strTmplId=${tmplId}&isLoadFromAPI=true`;
      const iframe = document.createElement("iframe");
      iframe.style.cssText = "position:fixed;top:-9999px;left:-9999px;width:800px;height:600px;";
      iframe.src = url;
      document.body.appendChild(iframe);
      try {
        await new Promise<void>((resolve, reject) => {
          iframe.onload = () => resolve();
          iframe.onerror = () => reject(new Error("iframe load error"));
          setTimeout(() => reject(new Error("iframe load timeout")), 15000);
        });
        await new Promise((r) => setTimeout(r, 500));
        return iframe.contentDocument ? iframe.contentDocument.documentElement.outerHTML : null;
      } finally {
        iframe.remove();
      }
    },
    { tmplId, orgId: env.ZOHO_MA_ORG_ID },
  );

  if (html && html.includes("No content has been configured for this template")) return null;
  return html;
}
