import { Router } from "express";
import { z } from "zod";
import { PORTFOLIOS, type PortfolioCode } from "@crm/shared";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { buildSubscriberExportWorkbook, SUBSCRIBER_STATUS_FILTERS } from "../services/subscriberExportService.js";

const bodySchema = z.object({
  // Empty is allowed only with ALL — that means every client on file (see buildSubscriberExportWorkbook).
  portfolioCodes: z.array(z.string()),
  statusFilter: z.enum(SUBSCRIBER_STATUS_FILTERS),
});

export const subscriberExportRouter = Router();
subscriberExportRouter.use(requireAuth);

subscriberExportRouter.post(
  "/",
  requirePermission("view"),
  asyncHandler(async (req, res) => {
    const body = bodySchema.parse(req.body);
    const validCodes = new Set(PORTFOLIOS.map((p) => p.code));
    const portfolioCodes = body.portfolioCodes.filter((c): c is PortfolioCode => validCodes.has(c as PortfolioCode));
    if (body.portfolioCodes.length === 0 && body.statusFilter !== "ALL") {
      throw new HttpError(400, "Select at least one basket");
    }
    if (body.portfolioCodes.length > 0 && portfolioCodes.length === 0) {
      throw new HttpError(400, "None of the given baskets are recognized");
    }

    const buffer = await buildSubscriberExportWorkbook(portfolioCodes, body.statusFilter);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="subscribers-export.xlsx"`);
    res.send(buffer);
  }),
);
