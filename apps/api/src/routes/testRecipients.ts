import { Router } from "express";
import { z } from "zod";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { listTestRecipients, addTestRecipient, updateTestRecipient, removeTestRecipient } from "../services/testRecipientService.js";

const testRecipientSchema = z.object({
  name: z.string().min(1),
  email: z.string().email(),
  phone: z.string().min(1),
});

export const testRecipientsRouter = Router();
testRecipientsRouter.use(requireAuth);

testRecipientsRouter.get(
  "/",
  asyncHandler(async (_req, res) => {
    res.json({ recipients: await listTestRecipients() });
  }),
);

testRecipientsRouter.post(
  "/",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    const body = testRecipientSchema.parse(req.body);
    const created = await addTestRecipient(body);
    res.status(201).json({ recipient: created });
  }),
);

testRecipientsRouter.patch(
  "/:id",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    const body = testRecipientSchema.parse(req.body);
    const updated = await updateTestRecipient(req.params.id, body);
    if (!updated) throw new HttpError(404, "Test recipient not found");
    res.json({ recipient: updated });
  }),
);

testRecipientsRouter.delete(
  "/:id",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    const removed = await removeTestRecipient(req.params.id);
    if (!removed) throw new HttpError(404, "Test recipient not found");
    res.json({ ok: true });
  }),
);
