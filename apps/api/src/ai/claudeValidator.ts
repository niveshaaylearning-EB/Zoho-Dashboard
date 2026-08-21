import Anthropic from "@anthropic-ai/sdk";
import type { ValidationResult } from "@crm/shared";
import { env } from "../config/env.js";

const client = env.ANTHROPIC_API_KEY ? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY }) : null;

export interface ClaudeValidationInput {
  communicationType: string;
  portfolioName: string;
  communicationDate: string;
  emailSubject?: string | null;
  emailHtml?: string | null;
  whatsappContent?: string | null;
  sampleRecipientName?: string;
}

const RESPONSE_SCHEMA = {
  name: "content_validation_result",
  description: "Structured validation result for a rendered CRM communication",
  input_schema: {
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
 * Claude's supplementary content check (spec Section 14). This is
 * additive/advisory only — it never gates the DRAFT/APPROVAL state machine
 * (that stays deterministic, see validationService.ts) and it never sends
 * anything. If no API key is configured, skip silently rather than blocking
 * the workflow on an optional check.
 */
export async function runClaudeContentValidation(input: ClaudeValidationInput): Promise<ValidationResult | null> {
  if (!client) return null;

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

  const message = await client.messages.create({
    model: "claude-sonnet-5",
    max_tokens: 1024,
    messages: [{ role: "user", content: prompt }],
    tools: [{ ...RESPONSE_SCHEMA, type: "custom" } as Anthropic.Messages.Tool],
    tool_choice: { type: "tool", name: RESPONSE_SCHEMA.name },
  });

  const toolUse = message.content.find((block) => block.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") return null;

  const result = toolUse.input as ValidationResult;
  return {
    passed: Boolean(result.passed),
    errors: result.errors ?? [],
    warnings: result.warnings ?? [],
  };
}
