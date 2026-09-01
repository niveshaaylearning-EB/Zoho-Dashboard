import { Router } from "express";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { db, communicationTemplates, templateFolders } from "@crm/db";
import { createTemplateFolderSchema, renameTemplateFolderSchema, createTemplateSchema, updateTemplateSchema } from "@crm/shared";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { syncEmailTemplatesFromZoho } from "../services/templateSyncService.js";

export const templatesRouter = Router();
templatesRouter.use(requireAuth);

async function getFolderOr404(id: string) {
  const [folder] = await db.select().from(templateFolders).where(eq(templateFolders.id, id));
  if (!folder) throw new HttpError(404, "Template folder not found");
  return folder;
}

async function getTemplateOr404(id: string) {
  const [template] = await db.select().from(communicationTemplates).where(eq(communicationTemplates.id, id));
  if (!template) throw new HttpError(404, "Template not found");
  return template;
}

templatesRouter.get(
  "/folders",
  asyncHandler(async (req, res) => {
    const channel = typeof req.query.channel === "string" ? req.query.channel : undefined;
    const rows = await db
      .select({
        id: templateFolders.id,
        name: templateFolders.name,
        channel: templateFolders.channel,
        createdAt: templateFolders.createdAt,
        updatedAt: templateFolders.updatedAt,
        templateCount: sql<number>`count(${communicationTemplates.id})::int`,
      })
      .from(templateFolders)
      .leftJoin(communicationTemplates, eq(communicationTemplates.folderId, templateFolders.id))
      .where(channel ? eq(templateFolders.channel, channel as "EMAIL" | "WHATSAPP") : undefined)
      .groupBy(templateFolders.id);
    res.json({ folders: rows });
  }),
);

templatesRouter.post(
  "/folders",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    const input = createTemplateFolderSchema.parse(req.body);
    const [folder] = await db.insert(templateFolders).values(input).returning();
    res.status(201).json({ folder });
  }),
);

templatesRouter.patch(
  "/folders/:id",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    await getFolderOr404(req.params.id);
    const input = renameTemplateFolderSchema.parse(req.body);
    const [folder] = await db
      .update(templateFolders)
      .set({ name: input.name, updatedAt: new Date() })
      .where(eq(templateFolders.id, req.params.id))
      .returning();
    res.json({ folder });
  }),
);

templatesRouter.delete(
  "/folders/:id",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    await getFolderOr404(req.params.id);
    // Templates inside are un-categorized (folderId -> null via the FK's onDelete: "set null"), not deleted.
    await db.delete(templateFolders).where(eq(templateFolders.id, req.params.id));
    res.json({ ok: true });
  }),
);

templatesRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const channel = typeof req.query.channel === "string" ? req.query.channel : undefined;
    const portfolioCode = typeof req.query.portfolioCode === "string" ? req.query.portfolioCode : undefined;
    const folderId = typeof req.query.folderId === "string" ? req.query.folderId : undefined;
    const communicationType = typeof req.query.communicationType === "string" ? req.query.communicationType : undefined;
    const includeInactive = req.query.includeInactive === "true";

    const conditions = [];
    if (channel) conditions.push(eq(communicationTemplates.channel, channel as "EMAIL" | "WHATSAPP"));
    if (portfolioCode) conditions.push(eq(communicationTemplates.portfolioCode, portfolioCode));
    if (folderId) conditions.push(eq(communicationTemplates.folderId, folderId));
    if (!includeInactive) conditions.push(eq(communicationTemplates.isActive, true));
    // Templates from before this field existed (communicationType is null) predate every type
    // except the original Rebalance flow, so they're treated as Rebalance-compatible. Any other
    // type must match explicitly -- a basket with nothing tagged for that type should show no
    // match, not silently fall back to an unrelated template (confirmed live: this is exactly
    // what broke Green Energy's Day 2 Rebalance auto-select before this filter existed).
    if (communicationType) {
      conditions.push(
        communicationType === "Rebalance"
          ? or(eq(communicationTemplates.communicationType, communicationType), isNull(communicationTemplates.communicationType))
          : eq(communicationTemplates.communicationType, communicationType),
      );
    }

    const rows = await db
      .select()
      .from(communicationTemplates)
      .where(conditions.length ? and(...conditions) : undefined);
    res.json({ templates: rows });
  }),
);

// No Zoho API exists for email templates — this drives a real, already-logged-in browser
// session over CDP (see integrations/zohoBrowser/). Requires start-zoho-browser.bat to have
// been run and logged in first; returns a clear 400 (not a crash) if that session isn't there.
templatesRouter.post(
  "/sync-from-zoho",
  requirePermission("edit"),
  asyncHandler(async (_req, res) => {
    const result = await syncEmailTemplatesFromZoho();
    if (!result.ok) {
      throw new HttpError(400, result.reason ?? "Sync failed");
    }
    res.json(result);
  }),
);

templatesRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const template = await getTemplateOr404(req.params.id);
    res.json({ template });
  }),
);

templatesRouter.post(
  "/",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    const input = createTemplateSchema.parse(req.body);
    const [template] = await db
      .insert(communicationTemplates)
      .values({
        templateCode: input.templateCode,
        channel: input.channel,
        portfolioCode: input.portfolioCode,
        folderId: input.folderId,
        subject: input.subject,
        content: input.content,
        variables: input.variables ?? [],
        whatsappJourneyKey: input.whatsappJourneyKey,
        whatsappTriggerKey: input.whatsappTriggerKey,
      })
      .returning();
    res.status(201).json({ template });
  }),
);

templatesRouter.patch(
  "/:id",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    await getTemplateOr404(req.params.id);
    const input = updateTemplateSchema.parse(req.body);
    const [template] = await db
      .update(communicationTemplates)
      .set({ ...input, updatedAt: new Date() })
      .where(eq(communicationTemplates.id, req.params.id))
      .returning();
    res.json({ template });
  }),
);

templatesRouter.delete(
  "/:id",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    await getTemplateOr404(req.params.id);
    // Soft delete: keeps isActive=false rather than removing the row, so jobs that
    // already reference this templateCode can still be re-rendered/audited later.
    const [template] = await db
      .update(communicationTemplates)
      .set({ isActive: false, updatedAt: new Date() })
      .where(eq(communicationTemplates.id, req.params.id))
      .returning();
    res.json({ template });
  }),
);
