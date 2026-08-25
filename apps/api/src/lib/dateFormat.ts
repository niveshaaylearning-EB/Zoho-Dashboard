const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function ordinal(day: number): string {
  if (day >= 11 && day <= 13) return `${day}th`;
  switch (day % 10) {
    case 1:
      return `${day}st`;
    case 2:
      return `${day}nd`;
    case 3:
      return `${day}rd`;
    default:
      return `${day}th`;
  }
}

/** "2026-08-14" -> "14-Aug-2026" */
export function formatDateShort(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return `${d}-${MONTHS_SHORT[m - 1]}-${y}`;
}

/** "2026-08-14" -> "14th August 2026" */
export function formatDateLong(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return `${ordinal(d)} ${MONTHS_LONG[m - 1]} ${y}`;
}

/** "2026-08-14" -> "14082026" (DDMMYYYY) — used in generated names like Zoho campaign names. */
export function formatDateCompact(isoDate: string): string {
  const [y, m, d] = isoDate.split("-");
  return `${d}${m}${y}`;
}

/**
 * Current date/time in the given IANA timezone, formatted for scheduleCampaign's params.
 * `bufferMinutes` pushes the result forward — confirmed live that Zoho rejects
 * ("cannot be scheduled for an earlier Date/Time") a schedule request for the literal current
 * minute, since a few seconds of network round-trip land it in the past by the time Zoho
 * processes it. A small buffer keeps it safely in the future.
 */
export function nowInTimezone(timezone: string, bufferMinutes = 0): { date: string; time: string } {
  const now = new Date(Date.now() + bufferMinutes * 60_000);
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hour12: false }).format(now);
  return { date, time };
}
