/**
 * The path a forwarded request will reach inside a section engine, for checking against that
 * section's blocked endpoints (routes/crm.ts, routes/distributor.ts, routes/jobs.ts).
 *
 * The engines decode %-escapes before they route ("/%69nternal/team" IS "/internal/team" to
 * FastAPI), so a check on the raw text could be walked round. This decodes the path once, the way
 * the engine will, and refuses anything that isn't a plain path: a malformed or double escape
 * ("%2569"), a backslash, an empty or dot segment ("//", "/./", "/../"), a control character, or a
 * "?" or "#" hidden in the path. What is checked is then exactly what the engine routes.
 *
 * Returns null for a path that is refused (callers answer 404). The request itself is still
 * forwarded with its original path, which the engine decodes the same way.
 */
export function decodedEnginePath(rawPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (!decoded.startsWith("/")) return null;
  if (/[\u0000-\u001f\u007f]/.test(decoded)) return null;
  const segments = decoded.slice(1).split("/");
  // Every blocked endpoint is matched on the first two segments, so only those must be plain
  // text. Later segments are values (e.g. an e-mail in /prospects/access/<email>) and may hold
  // any character, as before this check was added.
  if (segments.slice(0, 2).some((s) => /[%\\?#]/.test(s))) return null;
  // An empty segment anywhere but at the end ("/a//b", "//a"); "/a/" is fine.
  if (segments.slice(0, -1).some((s) => s === "")) return null;
  if (segments.some((s) => s === "." || s === "..")) return null;
  return decoded;
}
