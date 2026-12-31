import { Router } from "express";
import { z } from "zod";
import { PORTFOLIOS, type PortfolioCode } from "@crm/shared";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { SUBSCRIBER_STATUS_FILTERS } from "../services/subscriberExportService.js";
import { buildCampaignExportWorkbook } from "../services/campaignExportService.js";

const bodySchema = z.object({
  portfolioCodes: z.array(z.string()).min(1).max(PORTFOLIOS.length),
  statusFilters: z.array(z.enum(SUBSCRIBER_STATUS_FILTERS)).min(1).max(SUBSCRIBER_STATUS_FILTERS.length),
  removeDuplicates: z.boolean(),
  onlyOneBasket: z.boolean(),
});

export const campaignExportRouter = Router();
campaignExportRouter.use(requireAuth);

campaignExportRouter.post(
  "/",
  requirePermission("view"),
  asyncHandler(async (req, res) => {
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, "Pick at least one basket and one status");
    const body = parsed.data;

    const validCodes = new Set<string>(PORTFOLIOS.map((p) => p.code));
    const portfolioCodes = [...new Set(body.portfolioCodes)].filter((c): c is PortfolioCode => validCodes.has(c));
    if (portfolioCodes.length === 0) throw new HttpError(400, "None of the given baskets are recognized");

    const result = await buildCampaignExportWorkbook({
      portfolioCodes,
      statusFilters: [...new Set(body.statusFilters)],
      removeDuplicates: body.removeDuplicates,
      onlyOneBasket: body.onlyOneBasket,
    });
    if (!result) throw new HttpError(404, "Nobody matches those baskets, statuses and options.");

    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="campaign-export.xlsx"`);
    res.send(result.buffer);
  }),
);
