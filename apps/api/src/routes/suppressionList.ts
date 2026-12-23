import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import {
  OPT_OUTS,
  bulkUpsertFromFile,
  getSuppression,
  listSuppressions,
  loadContactBlocker,
  removeSuppression,
  updateSuppression,
  upsertSuppression,
} from "../services/suppressionService.js";
import { pendingZohoRuns, recentZohoOutcomes, syncSuppressionChange, type Contact } from "../services/suppressionZoho.js";

/**
 * Communication > Suppression List (services/suppressionService.ts). Mounted behind login and the
 * Communication section (app.ts); reading needs "view", changing it needs "edit". Every change is
 * also carried over to Zoho's basket lists in the background (services/suppressionZoho.ts).
 */
export const suppressionListRouter = Router();
suppressionListRouter.use(requireAuth);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

const entrySchema = z.object({
  name: z.string().max(200).optional().nullable(),
  email: z.string().max(320).optional().nullable(),
  phone: z.string().max(40).optional().nullable(),
  optOut: z.enum(OPT_OUTS),
  note: z.string().max(500).optional().nullable(),
});

const who = (req: { user?: { name?: string | null; email: string } }) => req.user?.name || req.user?.email || "";
const label = (e: { name?: string | null; email?: string | null; phone?: string | null }) =>
  e.name || e.email || (e.phone ? `+91 ${e.phone}` : "an entry");
const contactOf = (e: { email: string | null; phone: string | null }): Contact => ({ email: e.email, phone: e.phone });
const asBadRequest = (err: unknown): never => {
  throw new HttpError(400, err instanceof Error ? err.message : "Invalid entry");
};

suppressionListRouter.get(
  "/",
  requirePermission("view"),
  asyncHandler(async (_req, res) => {
    res.json({ entries: await listSuppressions(), zoho: { pending: pendingZohoRuns(), recent: recentZohoOutcomes() } });
  }),
);

suppressionListRouter.post(
  "/",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    const body = entrySchema.parse(req.body);
    const before = await loadContactBlocker();
    const result = await upsertSuppression(body, who(req)).catch(asBadRequest);
    const entry = result.entry!;
    await syncSuppressionChange({
      what: `${result.created ? "Added" : "Updated"} ${label(entry)}`,
      before,
      contacts: [contactOf(entry), { email: body.email ?? null, phone: body.phone ?? null }],
      entryIds: [entry.id],
    });
    res.status(result.created ? 201 : 200).json({ ...result, entry: { ...entry, zohoStatus: "PENDING", zohoNote: "Updating Zoho…" } });
  }),
);

suppressionListRouter.post(
  "/bulk",
  requirePermission("edit"),
  upload.single("file"),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new HttpError(400, "No file uploaded");
    const optOut = z.enum(OPT_OUTS).parse(req.body?.optOut);
    const before = await loadContactBlocker();
    const { entries, ...result } = await bulkUpsertFromFile(req.file.buffer, optOut, who(req)).catch(asBadRequest);
    if (entries.length) {
      await syncSuppressionChange({
        what: `File upload: ${entries.length} ${entries.length === 1 ? "entry" : "entries"}`,
        before,
        contacts: entries.map(contactOf),
        entryIds: entries.map((e) => e.id),
      });
    }
    res.json(result);
  }),
);

suppressionListRouter.patch(
  "/:id",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().parse(req.params.id);
    const body = entrySchema.parse(req.body);
    const previous = await getSuppression(id);
    if (!previous) throw new HttpError(404, "Entry not found");
    const before = await loadContactBlocker();
    const entry = await updateSuppression(id, body).catch(asBadRequest);
    if (!entry) throw new HttpError(404, "Entry not found");
    await syncSuppressionChange({
      what: `Updated ${label(entry)}`,
      before,
      contacts: [contactOf(previous), contactOf(entry)],
      entryIds: [entry.id],
    });
    res.json({ entry: { ...entry, zohoStatus: "PENDING", zohoNote: "Updating Zoho…" } });
  }),
);

suppressionListRouter.delete(
  "/:id",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().parse(req.params.id);
    const before = await loadContactBlocker();
    const removed = await removeSuppression(id);
    if (!removed) throw new HttpError(404, "Entry not found");
    await syncSuppressionChange({ what: `Removed ${label(removed)}`, before, contacts: [contactOf(removed)], entryIds: [] });
    res.json({ ok: true });
  }),
);

// Applies an entry to Zoho again (e.g. after a failed update): everything its current choice needs.
suppressionListRouter.post(
  "/:id/zoho-sync",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().parse(req.params.id);
    const entry = await getSuppression(id);
    if (!entry) throw new HttpError(404, "Entry not found");
    await syncSuppressionChange({ what: `Retried ${label(entry)}`, before: "UNKNOWN", contacts: [contactOf(entry)], entryIds: [entry.id] });
    res.json({ entry: { ...entry, zohoStatus: "PENDING", zohoNote: "Updating Zoho…" } });
  }),
);
