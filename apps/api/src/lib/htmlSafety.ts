const EMAIL_PATTERN = /([a-zA-Z0-9._%+-]+)@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g;

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/**
 * Escapes free-text typed into a structured form field (e.g. a stock card's badge/title/
 * description) before it's spliced into an email's HTML — someone typing a stray "<" or "&" would
 * otherwise silently break the surrounding markup, exactly the kind of unbalanced-tag bug that
 * broke every Day 2 Rebalance template's layout earlier (see buildCards in routes/communications.ts).
 */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

/**
 * Confirmed live: our email content endpoint is fetched by Zoho through a Cloudflare tunnel,
 * and Cloudflare's edge auto-rewrites plain-text email addresses in HTML responses into its
 * "[email protected]" placeholder (Scrape Shield's Email Address Obfuscation) — before Zoho's
 * importer ever sees the real address. That's a zone-level Cloudflare feature on
 * *.trycloudflare.com we don't control. Encoding just the "@" as an HTML entity dodges their
 * plain-text pattern match while rendering identically for real recipients (browsers and email
 * clients decode &#64; back to "@" in both visible text and mailto: hrefs).
 */
export function guardEmailAddressesFromObfuscation(html: string): string {
  const withEncodedAt = html.replace(EMAIL_PATTERN, (_match, local: string, domain: string) => `${local}&#64;${domain}`);
  // Confirmed live: Cloudflare still rewrites href="mailto:...&#64;..." even with the "@"
  // entity-encoded — it evidently decodes entities before pattern-matching mailto: links
  // specifically (plain visible text is left alone by the same encoding, just not this). Entity-
  // encoding the leading "m" breaks their literal "mailto:" prefix match; browsers still parse
  // &#109;ailto: as the mailto: scheme correctly.
  return withEncodedAt.replace(/\bmailto:/g, "&#109;ailto:");
}
