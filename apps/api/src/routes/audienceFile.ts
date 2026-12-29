import { Router } from "express";
import multer from "multer";
import { PORTFOLIOS, portfolioCodeToName } from "@crm/shared";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import {
  parseAllActiveSubscribersInWorker,
  getCurrentFileImportCounts,
  replaceAllPortfolioAudiences,
  pushAllBasketsToZohoInBackground,
  parseDob,
  type ParsedContact,
} from "../services/audienceFileImportService.js";
import { ACTIVE_CYCLE_STATUSES } from "../config/smallcaseNameMap.js";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024 } });

export const audienceFileRouter = Router();
audienceFileRouter.use(requireAuth);

/**
 * One upload updates every basket's active-subscriber list at once — deliberately no
 * per-basket picking, confirmed with the user directly ("update the list for all baskets at
 * once, no need to ask for each basket individually").
 */
audienceFileRouter.post(
  "/parse",
  requirePermission("edit"),
  upload.single("file"),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new HttpError(400, "No file uploaded");

    let result;
    try {
      result = await parseAllActiveSubscribersInWorker(req.file.buffer);
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : "Failed to parse file");
    }

    const oldCounts = await getCurrentFileImportCounts();
    // "New count" here means the active audience about to be pushed to Zoho — matches
    // oldCount's meaning (see getCurrentFileImportCounts) — even though the full parsed set
    // (all statuses) is what actually gets stored, for the subscriber-status export.
    const baskets = PORTFOLIOS.map((p) => ({
      portfolioCode: p.code,
      portfolioName: portfolioCodeToName(p.code),
      oldCount: oldCounts[p.code] ?? 0,
      newCount: (result.contactsByPortfolio[p.code] ?? []).filter((c) => ACTIVE_CYCLE_STATUSES.has(c.cycleStatus)).length,
    }));

    res.json({ baskets, contactsByPortfolio: result.contactsByPortfolio, totalRowsInFile: result.totalRowsInFile });
  }),
);

/**
 * One step for the Business analysis upload: the same subscription file it just loaded also
 * refreshes every basket's client list here (Communication, the birthday export and CRM's
 * subscriber check all read it), so the file is uploaded once for every section. There is no
 * confirmation screen on this path, so a file that would shrink the active lists sharply (a partial
 * or filtered export) is refused instead of wiping clients; Update Clients still takes it.
 */
let importRunning = false;
const MIN_ACTIVE_SHARE = 0.8;

audienceFileRouter.post(
  "/import",
  requirePermission("edit"),
  upload.single("file"),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new HttpError(400, "No file uploaded");
    if (importRunning) throw new HttpError(409, "The client lists are already being updated from another upload.");
    importRunning = true;
    try {
      let result;
      try {
        result = await parseAllActiveSubscribersInWorker(req.file.buffer);
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : "Failed to read the file");
      }
      const { contactsByPortfolio } = result;

      const oldCounts = await getCurrentFileImportCounts();
      const oldActive = Object.values(oldCounts).reduce((a, b) => a + b, 0);
      const newActive = PORTFOLIOS.reduce(
        (sum, p) => sum + (contactsByPortfolio[p.code] ?? []).filter((c) => ACTIVE_CYCLE_STATUSES.has(c.cycleStatus)).length,
        0,
      );
      if (oldActive > 0 && newActive < oldActive * MIN_ACTIVE_SHARE) {
        throw new HttpError(
          409,
          `This file has ${newActive.toLocaleString("en-IN")} active subscribers against ${oldActive.toLocaleString("en-IN")} now, ` +
            "so the client lists were left as they are. If it is the full export, upload it in Update Clients to confirm.",
        );
      }

      await replaceAllPortfolioAudiences(contactsByPortfolio);
      pushAllBasketsToZohoInBackground(contactsByPortfolio);
      res.json({ updated: true, activeBefore: oldActive, activeNow: newActive });
    } finally {
      importRunning = false;
    }
  }),
);

interface ApplyBody {
  contactsByPortfolio?: unknown;
}

audienceFileRouter.post(
  "/apply",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    const body = req.body as ApplyBody;
    if (typeof body.contactsByPortfolio !== "object" || body.contactsByPortfolio === null) {
      throw new HttpError(400, "contactsByPortfolio is required");
    }
    const raw = body.contactsByPortfolio as Record<string, unknown>;

    const contactsByPortfolio: Record<string, ParsedContact[]> = {};
    for (const p of PORTFOLIOS) {
      const rows = Array.isArray(raw[p.code]) ? (raw[p.code] as unknown[]) : [];
      contactsByPortfolio[p.code] = rows
        .map((c) => {
          const row = c as Partial<ParsedContact>;
          return {
            email: typeof row.email === "string" ? row.email.trim() : "",
            firstName: typeof row.firstName === "string" ? row.firstName.trim() : "",
            phone: typeof row.phone === "string" ? row.phone.trim() : "",
            pan: typeof row.pan === "string" ? row.pan.trim().toUpperCase() : "",
            // Checked again here: it comes back from the browser, so only a real past date is kept.
            dob: typeof row.dob === "string" ? parseDob(row.dob) : "",
            cycleStatus: typeof row.cycleStatus === "string" ? row.cycleStatus.trim() : "",
          };
        })
        // Phone is optional — clients with none (mostly REQUESTED_ACCESS) are kept so "All
        // clients" includes everyone; see parseAllActiveSubscribersFromWorkbook.
        .filter((c) => c.email && c.firstName);
    }

    const results = await replaceAllPortfolioAudiences(contactsByPortfolio);
    pushAllBasketsToZohoInBackground(contactsByPortfolio);
    res.json({ results, zohoSyncStarted: true });
  }),
);
