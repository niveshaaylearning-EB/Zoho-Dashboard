import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { HttpError } from "../lib/asyncHandler.js";

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, details: err.details });
  }
  // Invalid input is the caller's mistake, not a server fault — show the first problem in plain
  // words (e.g. "Only @niveshaay.com email addresses can sign in") instead of a generic 500.
  if (err instanceof ZodError) {
    return res.status(400).json({ error: err.issues[0]?.message ?? "Invalid input", details: err.issues });
  }
  console.error(err);
  return res.status(500).json({ error: "Internal server error" });
}
