import type { ValidationIssue, ValidationResult } from "@crm/shared";
import type { communicationTemplates } from "@crm/db";
import { findUnresolvedPlaceholders } from "./templateRenderer.js";

type Template = typeof communicationTemplates.$inferSelect;

export interface RecipientContactCheck {
  id: string;
  label: string;
  email?: string | null;
  phone?: string | null;
}

export interface DeterministicValidationInput {
  job: {
    portfolioCode: string;
    communicationDate: string;
    sendDate: string;
    channels: string[];
  };
  emailTemplate?: Template | null;
  whatsappTemplate?: Template | null;
  renderedEmailHtml?: string | null;
  renderedWhatsappContent?: string | null;
  recipients: RecipientContactCheck[];
}

/**
 * Deterministic backend validation — the primary control per spec Section 7.
 * Blocks approval for: missing variables, wrong portfolio, wrong date,
 * inactive template, invalid recipient data, unverified WhatsApp template.
 */
export function runDeterministicValidation(input: DeterministicValidationInput): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  const { job, emailTemplate, whatsappTemplate, renderedEmailHtml, renderedWhatsappContent, recipients } = input;

  if (job.channels.includes("EMAIL")) {
    if (!emailTemplate) {
      errors.push({ code: "MISSING_TEMPLATE", message: "No email template selected for this job" });
    } else {
      if (!emailTemplate.isActive) {
        errors.push({ code: "INACTIVE_TEMPLATE", message: `Email template ${emailTemplate.templateCode} is inactive` });
      }
      if (emailTemplate.portfolioCode && emailTemplate.portfolioCode !== job.portfolioCode) {
        errors.push({
          code: "WRONG_PORTFOLIO",
          message: `Email template ${emailTemplate.templateCode} belongs to portfolio ${emailTemplate.portfolioCode}, not ${job.portfolioCode}`,
        });
      }
      if (renderedEmailHtml) {
        const unresolved = findUnresolvedPlaceholders(renderedEmailHtml);
        if (unresolved.length > 0) {
          errors.push({
            code: "MISSING_VARIABLES",
            message: `Unresolved placeholders in rendered email: ${unresolved.join(", ")}`,
          });
        }
      }
    }
  }

  if (job.channels.includes("WHATSAPP")) {
    if (!whatsappTemplate) {
      errors.push({ code: "MISSING_TEMPLATE", message: "No WhatsApp template selected for this job" });
    } else {
      if (!whatsappTemplate.isActive) {
        errors.push({
          code: "UNVERIFIED_WHATSAPP_TEMPLATE",
          message: `WhatsApp template ${whatsappTemplate.templateCode} is not an active/approved template`,
        });
      }
      if (whatsappTemplate.portfolioCode && whatsappTemplate.portfolioCode !== job.portfolioCode) {
        errors.push({
          code: "WRONG_PORTFOLIO",
          message: `WhatsApp template ${whatsappTemplate.templateCode} belongs to portfolio ${whatsappTemplate.portfolioCode}, not ${job.portfolioCode}`,
        });
      }
      if (renderedWhatsappContent) {
        const unresolved = findUnresolvedPlaceholders(renderedWhatsappContent);
        if (unresolved.length > 0) {
          errors.push({
            code: "MISSING_VARIABLES",
            message: `Unresolved placeholders in rendered WhatsApp content: ${unresolved.join(", ")}`,
          });
        }
      }
    }
  }

  const communicationDate = new Date(job.communicationDate);
  const sendDate = new Date(job.sendDate);
  if (Number.isNaN(communicationDate.getTime())) {
    errors.push({ code: "WRONG_DATE", message: "Communication date is invalid" });
  }
  if (Number.isNaN(sendDate.getTime())) {
    errors.push({ code: "WRONG_DATE", message: "Send date is invalid" });
  }
  if (!Number.isNaN(sendDate.getTime()) && sendDate.getTime() < Date.now() - 24 * 60 * 60 * 1000) {
    warnings.push({ code: "SEND_DATE_IN_PAST", message: "Send date is in the past" });
  }

  if (recipients.length === 0) {
    errors.push({ code: "NO_RECIPIENTS", message: "No eligible recipients resolved for this job" });
  }
  for (const recipient of recipients) {
    if (job.channels.includes("EMAIL") && !recipient.email) {
      errors.push({
        code: "INVALID_RECIPIENT_DATA",
        message: `Client ${recipient.label} has no email address`,
        recipientId: recipient.id,
      });
    }
  }

  // Missing phone only affects the WhatsApp channel for that one recipient — it doesn't
  // block the job (email still goes out, and everyone else still gets WhatsApp). Surface it
  // as a single count-based warning instead of one blocking error per recipient.
  if (job.channels.includes("WHATSAPP") && recipients.length > 0) {
    const withoutPhone = recipients.filter((r) => !r.phone).length;
    if (withoutPhone > 0) {
      const withPhone = recipients.length - withoutPhone;
      warnings.push({
        code: "MISSING_PHONE_NUMBERS",
        message:
          `Out of ${recipients.length} recipients, ${withPhone} have a phone number and ${withoutPhone} don't — ` +
          `no WhatsApp message will be sent to those ${withoutPhone}.`,
      });
    }
  }

  return { passed: errors.length === 0, errors, warnings };
}
