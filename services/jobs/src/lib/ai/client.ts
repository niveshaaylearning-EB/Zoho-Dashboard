import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";

export const AI_MODEL = process.env.ANTHROPIC_MODEL || "claude-opus-5-5";

type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export function aiConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

let client: Anthropic | null = null;
function getClient() {
  if (!client) client = new Anthropic({ maxRetries: 3, timeout: 5 * 60 * 1000 });
  return client;
}

export class AiError extends Error {
  /**
   * stopRun: a configuration or service problem that every further call in this run would hit too
   * (bad key, unknown model, rate limit or outage after the SDK's own retries). Per-item problems
   * (a refusal, a cut-off or malformed answer) leave it false so the rest of a batch still runs.
   */
  constructor(
    message: string,
    public readonly stopRun = false,
  ) {
    super(message);
  }
}

function apiFailure(err: unknown): AiError | null {
  if (err instanceof Anthropic.AuthenticationError) return new AiError("Anthropic API key was rejected (401). Check ANTHROPIC_API_KEY.", true);
  if (err instanceof Anthropic.PermissionDeniedError) return new AiError("Anthropic API permission denied (403).", true);
  if (err instanceof Anthropic.NotFoundError) return new AiError(`Model "${AI_MODEL}" not found. Check ANTHROPIC_MODEL.`, true);
  if (err instanceof Anthropic.BadRequestError) return new AiError(`Anthropic API rejected the request: ${err.message}`, true);
  if (err instanceof Anthropic.RateLimitError) return new AiError("Anthropic rate limit reached. Remaining jobs in this run are scored by rules.", true);
  if (err instanceof Anthropic.APIConnectionError) return new AiError("Could not reach the Anthropic API.", true);
  if (err instanceof Anthropic.APIError) return new AiError(`Anthropic API error ${err.status}: ${err.message}`, true);
  return null;
}

/**
 * One structured-output call. Returns the zod-validated object.
 * Server-side fallback ("default") is enabled so a policy decline on the primary model
 * is retried on the server's configured fallback model instead of failing outright.
 */
export async function structuredCall<S extends z.ZodType>(opts: {
  schema: S;
  system: string;
  user: string;
  effort?: Effort;
  maxTokens?: number;
}): Promise<{ data: z.infer<S>; model: string }> {
  if (!aiConfigured()) throw new AiError("AI is not configured. Set ANTHROPIC_API_KEY in the server environment.", true);
  try {
    const response = await getClient().beta.messages.parse({
      model: AI_MODEL,
      max_tokens: opts.maxTokens ?? 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: opts.effort ?? "medium", format: betaZodOutputFormat(opts.schema) },
      system: opts.system,
      messages: [{ role: "user", content: opts.user }],
    });
    if (response.stop_reason === "refusal") {
      throw new AiError(`The model declined this request${response.stop_details?.category ? ` (${response.stop_details.category})` : ""}.`);
    }
    if (response.stop_reason === "max_tokens") throw new AiError("AI response was cut off (max_tokens). Try again.");
    if (!response.parsed_output) throw new AiError("AI returned output that did not match the expected format.");
    return { data: response.parsed_output as z.infer<S>, model: response.model };
  } catch (err) {
    if (err instanceof AiError) throw err;
    throw apiFailure(err) ?? err;
  }
}

/** Plain-text generation (cover letters, tailored resumes). Streams to avoid HTTP timeouts on long outputs. */
export async function textCall(opts: { system: string; user: string; effort?: Effort; maxTokens?: number }): Promise<{ text: string; model: string }> {
  if (!aiConfigured()) throw new AiError("AI is not configured. Set ANTHROPIC_API_KEY in the server environment.", true);
  try {
    const stream = getClient().beta.messages.stream({
      model: AI_MODEL,
      max_tokens: opts.maxTokens ?? 32000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: opts.effort ?? "high" },
      system: opts.system,
      messages: [{ role: "user", content: opts.user }],
    });
    const msg = await stream.finalMessage();
    if (msg.stop_reason === "refusal") throw new AiError("The model declined this request.");
    const text = msg.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("")
      .trim();
    if (msg.stop_reason === "max_tokens") throw new AiError("AI response was cut off (max_tokens). Try again.");
    if (!text) throw new AiError("AI returned an empty response.");
    return { text, model: msg.model };
  } catch (err) {
    if (err instanceof AiError) throw err;
    throw apiFailure(err) ?? err;
  }
}
