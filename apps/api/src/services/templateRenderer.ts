const VARIABLE_PATTERN = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

export interface RenderResult {
  rendered: string;
  missingVariables: string[];
  usedVariables: string[];
}

/**
 * Renders a template's `{{variable}}` placeholders against a values map.
 * Never mutates the source template — always returns a new string, per the
 * spec's requirement that campaign-specific renders are stored separately
 * from the master template.
 */
export function renderTemplate(content: string, values: Record<string, string | undefined | null>): RenderResult {
  const missingVariables = new Set<string>();
  const usedVariables = new Set<string>();

  const rendered = content.replace(VARIABLE_PATTERN, (match, name: string) => {
    usedVariables.add(name);
    const value = values[name];
    if (value === undefined || value === null || value === "") {
      missingVariables.add(name);
      return match;
    }
    return value;
  });

  return {
    rendered,
    missingVariables: [...missingVariables],
    usedVariables: [...usedVariables],
  };
}

export function findUnresolvedPlaceholders(content: string): string[] {
  return [...content.matchAll(VARIABLE_PATTERN)].map((m) => m[1]);
}
