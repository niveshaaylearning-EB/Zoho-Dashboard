import { Router } from "express";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth } from "../middleware/auth.js";
import { getMailingLists } from "../integrations/zoho/listsClient.js";

export const zohoRouter = Router();
zohoRouter.use(requireAuth);

zohoRouter.get(
  "/lists",
  asyncHandler(async (_req, res) => {
    const lists = await getMailingLists();
    res.json({ lists });
  }),
);
