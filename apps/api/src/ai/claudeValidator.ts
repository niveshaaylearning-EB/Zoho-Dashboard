import { z } from "zod/v4";
import type { ValidationResult } from "@crm/shared";
import { env } from "../config/env.js";
import { callClaudeStructured } from "./claudeClient.js";
import { claudeAllowed, recordGeminiUsage } from "../services/aiBudget.js";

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

const Issue = z.object({ code: z.string(), message: z.string() });
const ClaudeResult = z.object({ passed: z.boolean(), errors: z.array(Issue), warnings: z.array(Issue) });

/**
 * Supplementary content check (spec Section 14). Claude (CLAUDE_MODEL) runs it while this month's
 * budget allows (services/aiBudget.ts); Gemini otherwise, or whenever Claude fails or declines.
 * Additive/advisory only — it never gates the DRAFT/APPROVAL state machine (that stays
 * deterministic, see validationService.ts) and it never sends anything. With neither key
 * configured it's skipped silently rather than blocking the workflow on an optional check.
 */
export async function runClaudeContentValidation(input: ClaudeValidationInput): Promise<ValidationResult | null> {
  const prompt = buildPrompt(input);
  if (await claudeAllowed()) {
    try {
      return await callClaudeStructured({
        feature: "content-check",
        system: "You review rendered client communications for problems before a human approves them. Report issues only; never rewrite content.",
        content: [{ type: "text", text: prompt }],
        schema: ClaudeResult,
      });
    } catch (err) {
      console.error("[content-check] Claude failed, using Gemini instead:", err);
    }
  }
  return runWithGemini(prompt);
}

function buildPrompt(input: ClaudeValidationInput): string {
  return `You are reviewing a rendered client communication before a human approves it for sending.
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
}

async function runWithGemini(prompt: string): Promise<ValidationResult | null> {
  if (!env.GEMINI_API_KEY) return null;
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

  await recordGeminiUsage("content-check", MODEL);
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
