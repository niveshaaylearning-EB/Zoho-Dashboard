import { Router } from "express";
import { z } from "zod";
import { PORTFOLIOS, type PortfolioCode } from "@crm/shared";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { buildSubscriberExportWorkbook, SUBSCRIBER_STATUS_FILTERS } from "../services/subscriberExportService.js";

const bodySchema = z
  .object({
    // Empty is allowed only with ALL — that means every client on file (see buildSubscriberExportWorkbook).
    portfolioCodes: z.array(z.string()),
    // One or more statuses (the page's tick boxes); statusFilter is the older single choice, still accepted.
    statusFilters: z.array(z.enum(SUBSCRIBER_STATUS_FILTERS)).min(1).max(SUBSCRIBER_STATUS_FILTERS.length).optional(),
    statusFilter: z.enum(SUBSCRIBER_STATUS_FILTERS).optional(),
  })
  .refine((b) => b.statusFilters || b.statusFilter, { message: "Pick at least one status" });

export const subscriberExportRouter = Router();
subscriberExportRouter.use(requireAuth);

subscriberExportRouter.post(
  "/",
  requirePermission("view"),
  asyncHandler(async (req, res) => {
    const body = bodySchema.parse(req.body);
    const statusFilters = [...new Set(body.statusFilters ?? [body.statusFilter!])];
    const validCodes = new Set(PORTFOLIOS.map((p) => p.code));
    const portfolioCodes = body.portfolioCodes.filter((c): c is PortfolioCode => validCodes.has(c as PortfolioCode));
    if (body.portfolioCodes.length === 0 && !statusFilters.includes("ALL")) {
      throw new HttpError(400, "Select at least one basket");
    }
    if (body.portfolioCodes.length > 0 && portfolioCodes.length === 0) {
      throw new HttpError(400, "None of the given baskets are recognized");
    }

    const buffer = await buildSubscriberExportWorkbook(portfolioCodes, statusFilters);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="subscribers-export.xlsx"`);
    res.send(buffer);
  }),
);
