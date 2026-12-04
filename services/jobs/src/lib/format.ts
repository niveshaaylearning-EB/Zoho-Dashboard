import { formatDistanceToNowStrict } from "date-fns";

export function ago(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const date = typeof d === "string" ? new Date(d) : d;
  if (isNaN(date.getTime())) return "—";
  const diff = Date.now() - date.getTime();
  if (diff < 60000 && diff > -60000) return "just now";
  return formatDistanceToNowStrict(date, { addSuffix: true });
}

/**
 * Dates are displayed in one fixed zone so server-rendered HTML matches the browser
 * (a UTC host such as Vercel would otherwise shift every timestamp by 5h30m).
 */
export const DISPLAY_TZ = "Asia/Kolkata";

const toDate = (d: Date | string) => (typeof d === "string" ? new Date(d) : d);

export function fmtDate(d: Date | string | null | undefined, withTime = false): string {
  if (!d) return "—";
  return toDate(d).toLocaleString("en-IN", {
    timeZone: DISPLAY_TZ,
    day: "numeric",
    month: "short",
    year: "numeric",
    ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
  });
}

/** "2 Dec 2026, 2:30 pm" */
export function fmtDateTime(d: Date | string | null | undefined): string {
  if (!d) return "—";
  return toDate(d).toLocaleString("en-IN", { timeZone: DISPLAY_TZ, dateStyle: "medium", timeStyle: "short" });
}

/** Hours elapsed since `d`. */
export function hoursSince(d: Date | string): number {
  return (Date.now() - toDate(d).getTime()) / 3600000;
}

const clock = new Intl.DateTimeFormat("en-GB", { timeZone: DISPLAY_TZ, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

/** "14:30:05" in the display timezone (scan log lines). */
export function fmtClock(d: Date = new Date()): string {
  return clock.format(d);
}

/** "2 Dec" */
export function fmtDayMonth(d: Date | string | null | undefined): string {
  if (!d) return "—";
  return toDate(d).toLocaleDateString("en-IN", { timeZone: DISPLAY_TZ, day: "numeric", month: "short" });
}

/** Convert a browser <input type="date|datetime-local"> value to an ISO instant in the browser's own timezone. */
export function localInputToIso(v: FormDataEntryValue | null, defaultTime = "09:00"): string | null {
  if (typeof v !== "string" || !v) return null;
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T${defaultTime}` : v);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

/** Freshness of a posting by its original posting date (falls back to discovery date). */
export function freshness(posted: Date | null | undefined, discovered: Date): { label: string; tone: "fresh" | "recent" | "aging" | "stale" } {
  const ref = posted ?? discovered;
  const days = (Date.now() - ref.getTime()) / 86400000;
  if (days < 3) return { label: "Fresh", tone: "fresh" };
  if (days < 10) return { label: "Recent", tone: "recent" };
  if (days < 30) return { label: "Aging", tone: "aging" };
  return { label: "Stale", tone: "stale" };
}

/** Where a job is done: "Remote (Worldwide)" / "Remote (India)" for remote roles, otherwise the city. */
export function placeLabel(
  j: { workMode: string; country?: string | null; city?: string | null; locationRaw?: string | null },
  fallback = "—",
): string {
  const international = !!j.country && j.country !== "India";
  if (international || j.workMode === "remote") return `Remote (${international ? j.country : "India"})`;
  return j.city ?? j.locationRaw ?? fallback;
}

export function expText(min: number | null | undefined, max: number | null | undefined) {
  if (min == null && max == null) return "Not stated";
  if (min != null && max != null) return `${min}–${max} yrs`;
  if (min != null) return `${min}+ yrs`;
  return `Up to ${max} yrs`;
}

export const WORK_MODE_LABEL: Record<string, string> = {
  remote: "Remote",
  hybrid: "Hybrid",
  office: "Office",
  unknown: "Not stated",
};

export const EMPLOYMENT_LABEL: Record<string, string> = {
  "full-time": "Full-time",
  contract: "Contract",
  "part-time": "Part-time",
  internship: "Internship",
  unknown: "Not stated",
};
