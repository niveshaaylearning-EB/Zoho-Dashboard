import { Router, type NextFunction, type Request, type Response } from "express";
import { HttpError } from "../lib/asyncHandler.js";
import { requireAuth } from "../middleware/auth.js";
import { env } from "../config/env.js";

/**
 * The old one-time "Import data" route (moving everything onto a new, empty server from the
 * browser). The data now lives in the shared PostgreSQL database, so the import itself is gone
 * for good — but the route still answers exactly as it did while it was switched off
 * (DATA_IMPORT_ENABLED unset): admin only, status says "not available", and an upload is refused.
 * Nothing here reads or writes any data.
 */
export const dataImportRouter = Router();
dataImportRouter.use(requireAuth);
dataImportRouter.use((req: Request, _res: Response, next: NextFunction) => {
  if (req.user?.email !== env.ADMIN_EMAIL) throw new HttpError(403, "Only the admin can import data");
  next();
});

const FILES = ["niveshaay-db.sql.gz", "email-tracker-data.tar.gz", "distributor-data.tar.gz", "SHA256SUMS.txt"];

dataImportRouter.get("/", (_req, res) => {
  res.json({ enabled: false, problems: [], available: false, busy: false, files: FILES });
});

dataImportRouter.post("/", (_req: Request, _res: Response, next: NextFunction) => {
  next(new HttpError(403, "Data import is switched off on this server (DATA_IMPORT_ENABLED)."));
});
