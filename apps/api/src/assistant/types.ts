import type { SectionKey } from "@crm/shared";

/** A lookup the assistant may ask for: sent to Claude as a tool definition. */
export type ToolDef = { name: string; description: string; input_schema: Record<string, unknown> };

/** What one section offers this user: how to read its data, and its lookups. */
export type Catalog = { brief: string; tools: ToolDef[] };

/** Who is asking — always from the signed-in session, never from the request body. */
export type AskUser = { id: string; email: string; name: string; isAdmin: boolean };

/**
 * One section's data. Every lookup is a fixed, read-only query written here or in the section's
 * engine (never SQL from the model), and sees only what this user sees in that section's screens.
 */
export interface Source {
  section: SectionKey;
  label: string;
  /** Tool names are sent to Claude as `${prefix}__${name}`. */
  prefix: string;
  catalog(user: AskUser): Promise<Catalog>;
  run(user: AskUser, tool: string, input: Record<string, unknown>): Promise<unknown>;
}

/** A lookup asked for with input it can't use: the message goes back to Claude so it can retry. */
export class ToolInputError extends Error {}
