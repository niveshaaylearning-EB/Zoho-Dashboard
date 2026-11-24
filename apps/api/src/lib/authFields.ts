import { z } from "zod";
import { env } from "../config/env.js";

/** Email and WhatsApp-number fields shared by sign-in, access requests and the admin's
 * "give access directly" form, so every way in applies the same rules. */
export const emailField = z
  .string()
  .trim()
  .toLowerCase()
  .email("Enter a valid email address")
  .refine((e) => e.endsWith(`@${env.ALLOWED_EMAIL_DOMAIN}`), `Only @${env.ALLOWED_EMAIL_DOMAIN} email addresses can sign in`);

// Accepts "+919876543210", "919876543210" or a bare 10-digit Indian number ("98765 43210").
export const phoneField = z
  .string()
  .transform((raw) => {
    const digits = raw.replace(/[^\d+]/g, "");
    if (/^\d{10}$/.test(digits)) return `+91${digits}`;
    if (/^91\d{10}$/.test(digits)) return `+${digits}`;
    return digits;
  })
  .refine((p) => /^\+\d{8,15}$/.test(p), "Enter a valid WhatsApp number, e.g. 98765 43210 or +919876543210");
