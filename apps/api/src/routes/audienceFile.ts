import { Router } from "express";
import multer from "multer";
import { PORTFOLIOS, type PortfolioCode } from "@crm/shared";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { getMailingLists } from "../integrations/zoho/listsClient.js";
import {
  parseActiveSubscribersInWorker,
  replacePortfolioAudience,
  pushContactsToZohoList,
  type ParsedContact,
} from "../services/audienceFileImportService.js";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024 } });

export const audienceFileRouter = Router();
audienceFileRouter.use(requireAuth);

function isPortfolioCode(value: unknown): value is PortfolioCode {
  return typeof value === "string" && PORTFOLIOS.some((p) => p.code === value);
}

audienceFileRouter.get(
  "/zoho-lists",
  asyncHandler(async (_req, res) => {
    const lists = await getMailingLists();
    res.json({ lists: lists.map((l) => ({ key: l.listkey, name: l.listname })) });
  }),
);

audienceFileRouter.post(
  "/parse",
  requirePermission("edit"),
  upload.single("file"),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new HttpError(400, "No file uploaded");
    if (!isPortfolioCode(req.body?.portfolioCode)) throw new HttpError(400, "portfolioCode is required and must be a known portfolio");

    let result;
    try {
      result = await parseActiveSubscribersInWorker(req.file.buffer, req.body.portfolioCode);
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : "Failed to parse file");
    }

    res.json({
      contacts: result.contacts,
      matchedCount: result.contacts.length,
      totalRowsInFile: result.totalRowsInFile,
    });
  }),
);

interface ApplyBody {
  portfolioCode?: unknown;
  contacts?: unknown;
  zohoListKey?: unknown;
  zohoPushLimit?: unknown;
}

audienceFileRouter.post(
  "/apply",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    const body = req.body as ApplyBody;
    if (!isPortfolioCode(body.portfolioCode)) throw new HttpError(400, "portfolioCode is required and must be a known portfolio");
    if (!Array.isArray(body.contacts)) throw new HttpError(400, "contacts must be an array");

    const contacts: ParsedContact[] = body.contacts
      .map((c) => {
        const row = c as Partial<ParsedContact>;
        return {
          email: typeof row.email === "string" ? row.email.trim() : "",
          firstName: typeof row.firstName === "string" ? row.firstName.trim() : "",
          lastName: typeof row.lastName === "string" && row.lastName.trim() ? row.lastName.trim() : undefined,
          phone: typeof row.phone === "string" ? row.phone.trim() : "",
        };
      })
      .filter((c) => c.email && c.firstName && c.phone);

    const dbResult = await replacePortfolioAudience(body.portfolioCode, contacts);

    let zoho: { attempted: number; pushed: number; failed: number; errors: string[] } | null = null;
    if (typeof body.zohoListKey === "string" && body.zohoListKey) {
      const limit = typeof body.zohoPushLimit === "number" && body.zohoPushLimit > 0 ? body.zohoPushLimit : contacts.length;
      zoho = await pushContactsToZohoList(body.zohoListKey, contacts.slice(0, limit));
    }

    res.json({ ...dbResult, zoho });
  }),
);
