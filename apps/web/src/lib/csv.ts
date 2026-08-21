/** Minimal CSV parser: handles quoted fields (including embedded commas/newlines) and "" escapes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
      continue;
    }

    if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else {
      field += c;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/**
 * Parses a Zoho-list-export-style CSV into { email, phone } pairs, matching header columns
 * loosely by keyword since Zoho's exact export header text/casing isn't guaranteed stable.
 */
export function parseContactPhoneCsv(text: string): { rows: { email: string; phone: string }[]; skipped: number } {
  const table = parseCsv(text);
  if (table.length === 0) return { rows: [], skipped: 0 };

  const header = table[0].map((h) => h.trim().toLowerCase());
  const emailCol = header.findIndex((h) => h.includes("email"));
  const phoneCol = header.findIndex((h) => h.includes("mobile") || h.includes("phone"));
  if (emailCol === -1 || phoneCol === -1) {
    throw new Error('Could not find an "email" and a "mobile"/"phone" column in the CSV header.');
  }

  const rows: { email: string; phone: string }[] = [];
  let skipped = 0;
  for (const line of table.slice(1)) {
    const email = line[emailCol]?.trim();
    const phone = line[phoneCol]?.trim();
    if (email && phone) rows.push({ email, phone });
    else skipped++;
  }
  return { rows, skipped };
}
