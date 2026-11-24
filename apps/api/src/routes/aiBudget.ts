import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { requireAuth } from "../middleware/auth.js";
import { env } from "../config/env.js";
import { decideBudget, getBudgetStatus, setDefaultCap, setMonthCap } from "../services/aiBudget.js";
import { logAudit } from "../services/jobService.js";

/** The admin's view of this month's Claude spend, and the choice once the limit is reached. */
export const aiBudgetRouter = Router();
aiBudgetRouter.use(requireAuth);
aiBudgetRouter.use((req: Request, _res: Response, next: NextFunction) => {
  if (req.user?.email !== env.ADMIN_EMAIL) throw new HttpError(403, "Only the admin can manage the AI budget");
  next();
});

aiBudgetRouter.get(
  "/",
  asyncHandler(async (_req, res) => {
    res.json(await getBudgetStatus());
  }),
);

aiBudgetRouter.post(
  "/decision",
  asyncHandler(async (req, res) => {
    const body = z
      .discriminatedUnion("action", [
        z.object({ action: z.literal("CONTINUE"), newCapInr: z.coerce.number().positive("Enter the new limit in ₹") }),
        z.object({ action: z.literal("GEMINI") }),
      ])
      .parse(req.body);
    try {
      await decideBudget(body.action, body.action === "CONTINUE" ? body.newCapInr : undefined, req.user!.id);
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
    res.json(await getBudgetStatus());
  }),
);

// Admin: change this month's limit and/or the limit every new month starts at.
aiBudgetRouter.put(
  "/limits",
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        monthCapInr: z.coerce.number().positive("Enter the limit in ₹").max(1_000_000).optional(),
        defaultCapInr: z.coerce.number().positive("Enter the limit in ₹").max(1_000_000).optional(),
      })
      .refine((b) => b.monthCapInr != null || b.defaultCapInr != null, "Nothing to change")
      .parse(req.body);
    try {
      if (body.defaultCapInr != null) await setDefaultCap(body.defaultCapInr, req.user!.id);
      if (body.monthCapInr != null) await setMonthCap(body.monthCapInr, req.user!.id);
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
    await logAudit({ userId: req.user!.id, action: "AI_BUDGET_LIMITS", entityType: "ai_budget", entityId: "limits", details: body });
    res.json(await getBudgetStatus());
  }),
);
