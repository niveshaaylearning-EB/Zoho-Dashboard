import type { ValidationResult } from "@crm/shared";
import { env } from "../config/env.js";

const MODEL = "gemini-3.6-flash";
const API_URL = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;

export interface ClaudeValidationInput {
  communicationType: string;
  portfolioName: string;
  communicationDate: string;
  emailSubject?: string | null;
  emailHtml?: string | null;
  whatsappContent?: string | null;
  sampleRecipientName?: string;
}

const RESPONSE_FUNCTION = {
  name: "content_validation_result",
  description: "Structured validation result for a rendered CRM communication",
  parameters: {
    type: "object",
    properties: {
      passed: { type: "boolean" },
      errors: {
        type: "array",
        items: {
          type: "object",
          properties: { code: { type: "string" }, message: { type: "string" } },
          required: ["code", "message"],
        },
      },
      warnings: {
        type: "array",
        items: {
          type: "object",
          properties: { code: { type: "string" }, message: { type: "string" } },
          required: ["code", "message"],
        },
      },
    },
    required: ["passed", "errors", "warnings"],
  },
} as const;

/**
 * Supplementary content check (spec Section 14), backed by Gemini's free-tier API instead of
 * Claude (no ongoing Anthropic API cost). This is additive/advisory only — it never gates the
 * DRAFT/APPROVAL state machine (that stays deterministic, see validationService.ts) and it never
 * sends anything. If no API key is configured, skip silently rather than blocking the workflow on
 * an optional check.
 */
export async function runClaudeContentValidation(input: ClaudeValidationInput): Promise<ValidationResult | null> {
  if (!env.GEMINI_API_KEY) return null;

  const prompt = `You are reviewing a rendered client communication before a human approves it for sending.
Check for: date mismatch (does the communication date make sense and match any dates mentioned in the copy),
portfolio mismatch (does the content refer to the right portfolio), missing personalization (unresolved or
generic placeholders like "there" instead of a name), broken placeholders (literal {{...}} left in the text),
and contradictory content (statements that conflict with each other or with the given communication type/date).
Do not rewrite the content. Only report what you find.

Communication type: ${input.communicationType}
Portfolio: ${input.portfolioName}
Communication date: ${input.communicationDate}
Sample recipient: ${input.sampleRecipientName ?? "(not provided)"}

Email subject: ${input.emailSubject ?? "(none)"}
Email HTML:
${input.emailHtml ?? "(none)"}

WhatsApp content:
${input.whatsappContent ?? "(none)"}`;

  const response = await fetch(`${API_URL}?key=${env.GEMINI_API_KEY}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      tools: [{ functionDeclarations: [RESPONSE_FUNCTION] }],
      toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [RESPONSE_FUNCTION.name] } },
    }),
  });

  if (!response.ok) {
    throw new Error(`Gemini content validation failed: ${response.status} ${await response.text()}`);
  }

  const data = await response.json();
  const call = data.candidates?.[0]?.content?.parts?.find((p: { functionCall?: unknown }) => p.functionCall)
    ?.functionCall as { args?: ValidationResult } | undefined;
  if (!call?.args) return null;

  return {
    passed: Boolean(call.args.passed),
    errors: call.args.errors ?? [],
    warnings: call.args.warnings ?? [],
  };
}
