import { Router } from "express";
import { z } from "zod";
import { PORTFOLIOS, type PortfolioCode } from "@crm/shared";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { SUBSCRIBER_STATUS_FILTERS } from "../services/subscriberExportService.js";
import { anyDobOnFile, buildBirthdayExportWorkbook } from "../services/birthdayExportService.js";

// A real calendar date as YYYY-MM-DD.
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), { message: "Not a real date" });

const bodySchema = z.object({
  from: isoDate,
  to: isoDate,
  // Empty is allowed only with ALL — that means every client on file, as in the subscriber export.
  portfolioCodes: z.array(z.string()).max(PORTFOLIOS.length),
  statusFilters: z.array(z.enum(SUBSCRIBER_STATUS_FILTERS)).min(1).max(SUBSCRIBER_STATUS_FILTERS.length),
});

export const birthdayExportRouter = Router();
birthdayExportRouter.use(requireAuth);

birthdayExportRouter.post(
  "/",
  requirePermission("view"),
  asyncHandler(async (req, res) => {
    const body = bodySchema.parse(req.body);
    const days = (Date.parse(body.to) - Date.parse(body.from)) / 86_400_000;
    if (days < 0) throw new HttpError(400, "The end date is before the start date");
    if (days > 365) throw new HttpError(400, "Pick a range of one year or less");

    const statusFilters = [...new Set(body.statusFilters)];
    const validCodes = new Set(PORTFOLIOS.map((p) => p.code));
    const portfolioCodes = body.portfolioCodes.filter((c): c is PortfolioCode => validCodes.has(c as PortfolioCode));
    if (body.portfolioCodes.length === 0 && !statusFilters.includes("ALL")) {
      throw new HttpError(400, "Select at least one basket");
    }
    if (body.portfolioCodes.length > 0 && portfolioCodes.length === 0) {
      throw new HttpError(400, "None of the given baskets are recognized");
    }

    const result = await buildBirthdayExportWorkbook(body.from, body.to, portfolioCodes, statusFilters);
    if (!result) {
      throw new HttpError(
        404,
        (await anyDobOnFile())
          ? "Nobody matches: no client with those baskets and statuses has a birthday in that range."
          : "No dates of birth are on file yet. Upload the latest subscription file in Update Clients first.",
      );
    }
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="birthdays-export.xlsx"`);
    res.send(result.buffer);
  }),
);
