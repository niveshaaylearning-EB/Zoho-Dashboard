import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod/v4";
import { env } from "../config/env.js";
import { recordClaudeUsage } from "../services/aiBudget.js";

let client: Anthropic | null = null;
export function getClient(): Anthropic {
  // One retry on transient errors (429/5xx); anything still failing falls back to Gemini at the
  // caller. Failed requests aren't billed, so the retry doesn't add cost.
  client ??= new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1 });
  return client;
}

/**
 * One structured Claude call: returns the parsed object, and records the call's real token cost
 * against this month's budget (services/aiBudget.ts). Throws if Claude declines or the output
 * doesn't parse — callers catch that and use Gemini instead, so a decline never blocks the user.
 */
export async function callClaudeStructured<T extends z.ZodType>(opts: {
  feature: string;
  system: string;
  content: Anthropic.ContentBlockParam[];
  schema: T;
  // Defaults to CLAUDE_MODEL. Expo reads pages with Haiku (cheap, bulk) and scores with Sonnet.
  model?: string;
  // Called with the call's ₹ cost (e.g. to total a discovery run's spend).
  onCost?: (inr: number) => void;
}): Promise<z.infer<T>> {
  const model = opts.model ?? env.CLAUDE_MODEL;
  const response = await getClient().messages.parse({
    model,
    max_tokens: 16000,
    system: opts.system,
    messages: [{ role: "user", content: opts.content }],
    output_config: { format: zodOutputFormat(opts.schema) },
  });

  // Billed whether or not the answer is usable, so record it first.
  opts.onCost?.(await recordClaudeUsage(opts.feature, model, response.usage.input_tokens, response.usage.output_tokens));

  if (response.stop_reason === "refusal") {
    throw new Error(`Claude declined (${response.stop_details?.category ?? "no category"})`);
  }
  if (response.parsed_output == null) {
    throw new Error(`Claude returned no usable output (stop reason: ${response.stop_reason})`);
  }
  return response.parsed_output as z.infer<T>;
}
