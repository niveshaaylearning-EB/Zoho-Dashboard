import { and, eq, isNull, not } from "drizzle-orm";
import { db, pool, templateFolders, communicationTemplates } from "@crm/db";
import { getZohoPage } from "../integrations/zohoBrowser/browserConnection.js";
import { listFoldersAndTemplates, extractTemplateContent } from "../integrations/zohoBrowser/templateScraper.js";
import { REBALANCE_TOMORROW_FOLDER_NAME, templatizeRebalanceDates } from "../lib/dateTemplating.js";

export interface TemplateSyncResult {
  ok: boolean;
  reason?: string;
  created?: number;
  updated?: number;
  unchanged?: number;
  skippedNoContent?: number;
  skippedError?: number;
  total?: number;
}

/**
 * iframe loads occasionally time out transiently (observed live) — one retry before giving up.
 * Distinguishes "no content configured" (a real, expected Zoho state) from a load error/timeout
 * (worth reporting separately, and worth retrying) so the sync summary doesn't conflate them.
 */
async function extractWithRetry(
  page: Parameters<typeof extractTemplateContent>[0],
  tmplId: string,
): Promise<{ content: string | null; errored: boolean }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return { content: await extractTemplateContent(page, tmplId), errored: false };
    } catch {
      if (attempt === 1) return { content: null, errored: true };
    }
  }
  return { content: null, errored: true };
}

function slugify(name: string): string {
  return name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

async function uniqueTemplateCode(baseName: string, existingCodes: Set<string>): Promise<string> {
  let code = slugify(baseName);
  let suffix = 1;
  while (existingCodes.has(code)) {
    code = `${slugify(baseName)}_${++suffix}`;
  }
  existingCodes.add(code);
  return code;
}

/**
 * Used by both the "Sync from Zoho" button (routes/templates.ts) and the scheduled check
 * (server.ts). Only covers EMAIL-channel templates whose content_type Zoho's
 * TemplatePreviewAction.do actually renders (see templateScraper.ts) — the ~33 templates using
 * the newer block-based editor return null content and are counted under skippedNoContent, not
 * touched either way.
 */
export async function syncEmailTemplatesFromZoho(): Promise<TemplateSyncResult> {
  // One sync at a time, wherever it starts (the dashboard's schedule, its button, or the PC sync task in
  // scripts/template-sync-pc.ts): a database lock, so two runs can never insert the same template twice.
  const lock = await pool.connect();
  try {
    const { rows } = await lock.query("select pg_try_advisory_lock(hashtext('hub.zoho_template_sync')) as got");
    if (!rows[0]?.got) return { ok: false, reason: "A template sync is already running; try again in a few minutes." };
    try {
      return await syncTemplates();
    } finally {
      await lock.query("select pg_advisory_unlock(hashtext('hub.zoho_template_sync'))").catch(() => {});
    }
  } finally {
    lock.release();
  }
}

async function syncTemplates(): Promise<TemplateSyncResult> {
  let page;
  try {
    page = await getZohoPage();
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  }

  const { folders, templates } = await listFoldersAndTemplates(page);
  const folderNameByZohoId = new Map(folders.map((f) => [f.folderId, f.folderName]));

  // 1. Upsert folders by zohoFolderId.
  const folderIdMap = new Map<string, string>(); // zoho folder_id -> our folder uuid
  for (const f of folders) {
    const [existing] = await db
      .select()
      .from(templateFolders)
      .where(and(eq(templateFolders.zohoFolderId, f.folderId), eq(templateFolders.channel, "EMAIL")));

    if (existing) {
      folderIdMap.set(f.folderId, existing.id);
      if (existing.name !== f.folderName) {
        await db
          .update(templateFolders)
          .set({ name: f.folderName, updatedAt: new Date() })
          .where(eq(templateFolders.id, existing.id));
      }
    } else {
      const [created] = await db
        .insert(templateFolders)
        .values({ name: f.folderName, channel: "EMAIL", zohoFolderId: f.folderId })
        .returning();
      folderIdMap.set(f.folderId, created.id);
    }
  }

  // 2. Existing templates already synced from Zoho, keyed by zohoTemplateId.
  const existingRows = await db
    .select()
    .from(communicationTemplates)
    .where(and(eq(communicationTemplates.channel, "EMAIL"), not(isNull(communicationTemplates.zohoTemplateId))));
  const byZohoId = new Map(existingRows.map((r) => [r.zohoTemplateId as string, r]));

  const allCodesRows = await db.select({ templateCode: communicationTemplates.templateCode }).from(communicationTemplates);
  const usedCodes = new Set(allCodesRows.map((r) => r.templateCode));

  let created = 0;
  let updated = 0;
  let unchanged = 0;
  let skippedNoContent = 0;
  let skippedError = 0;

  for (const t of templates) {
    const { content: rawContent, errored } = await extractWithRetry(page, t.tmplId);
    if (!rawContent) {
      if (errored) skippedError++;
      else skippedNoContent++;
      continue;
    }

    // Zoho's own copy still hardcodes the rebalance date twice per email — re-templatize on every
    // sync so a re-sync from Zoho can never undo the {{rebalance_date_*}} substitution.
    const isRebalanceTomorrowFolder = folderNameByZohoId.get(t.folderId ?? "") === REBALANCE_TOMORROW_FOLDER_NAME;
    const content = isRebalanceTomorrowFolder ? templatizeRebalanceDates(rawContent) : rawContent;

    const mappedFolderId = t.folderId ? folderIdMap.get(t.folderId) ?? null : null;
    const existing = byZohoId.get(t.tmplId);

    if (!existing) {
      const templateCode = await uniqueTemplateCode(t.tmplName, usedCodes);
      await db.insert(communicationTemplates).values({
        templateCode,
        channel: "EMAIL",
        folderId: mappedFolderId,
        subject: t.tmplName,
        content,
        variables: isRebalanceTomorrowFolder ? ["rebalance_date_short", "rebalance_date_long"] : undefined,
        zohoTemplateId: t.tmplId,
      });
      created++;
    } else if (existing.content !== content || existing.folderId !== mappedFolderId || existing.subject !== t.tmplName) {
      await db
        .update(communicationTemplates)
        .set({
          content,
          folderId: mappedFolderId,
          subject: t.tmplName,
          variables: isRebalanceTomorrowFolder ? ["rebalance_date_short", "rebalance_date_long"] : existing.variables,
          version: (existing.version ?? 1) + 1,
          updatedAt: new Date(),
        })
        .where(eq(communicationTemplates.id, existing.id));
      updated++;
    } else {
      unchanged++;
    }
  }

  return { ok: true, created, updated, unchanged, skippedNoContent, skippedError, total: templates.length };
}
