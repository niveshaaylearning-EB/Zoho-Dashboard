// Zoho's "Rebalance Email Tomorrow" templates hardcode the rebalance date twice per email, in two
// different formats (e.g. "14-Aug-2026" in the preheader/body, "14th August 2026" in the highlighted
// date box) — copy-pasted per portfolio, so reusing a template for a new date meant manually editing
// both spots, and they'd drift out of sync if one was missed (observed live: one template's hidden
// preheader still said "14-Aug-2026" while its visible date box had already been updated to "18th
// August 2026"). Replacing both formats with the same two `{{rebalance_date_*}}` placeholders means
// there's exactly one thing to edit (the job's communication date) and both spots always agree.
export const REBALANCE_TOMORROW_FOLDER_NAME = "Rebalance Email Tomorrow";

const SHORT_DATE_PATTERN = /\b\d{1,2}-[A-Z][a-z]{2}-\d{4}\b/g;
const LONG_DATE_PATTERN = /\b\d{1,2}(?:st|nd|rd|th)\s+[A-Z][a-z]+\s+\d{4}\b/g;

export function templatizeRebalanceDates(html: string): string {
  return html.replace(SHORT_DATE_PATTERN, "{{rebalance_date_short}}").replace(LONG_DATE_PATTERN, "{{rebalance_date_long}}");
}
