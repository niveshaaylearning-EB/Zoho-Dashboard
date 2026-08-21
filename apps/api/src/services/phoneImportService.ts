import { sql } from "drizzle-orm";
import { db, clients } from "@crm/db";

export interface PhoneImportRow {
  email: string;
  phone: string;
}

export interface PhoneImportResult {
  submitted: number;
  matched: number;
}

/**
 * Bulk-updates clients.phone by email, for CSVs exported straight from a Zoho list's Contacts
 * tab (which has a Mobile column the getleads API doesn't expose — see phoneImportService's
 * caller for why this exists). One statement per batch via unnest(), not one UPDATE per row, so
 * this stays fast at real list sizes (tens of thousands of rows).
 */
export async function importPhoneNumbers(rows: PhoneImportRow[]): Promise<PhoneImportResult> {
  const cleaned = rows.filter((r) => r.email && r.phone);
  if (cleaned.length === 0) return { submitted: 0, matched: 0 };

  const BATCH_SIZE = 1000;
  let matched = 0;
  for (let i = 0; i < cleaned.length; i += BATCH_SIZE) {
    const batch = cleaned.slice(i, i + BATCH_SIZE);
    // Plain array params get interpolated by drizzle as a parenthesized tuple, which Postgres
    // reads as a row constructor ("record") — not castable to text[]. Building the array via
    // ARRAY[...] with one bound param per element sidesteps that.
    const emailsSql = sql.join(batch.map((r) => sql`${r.email}`), sql.raw(", "));
    const phonesSql = sql.join(batch.map((r) => sql`${r.phone}`), sql.raw(", "));
    const result = await db.execute(sql`
      UPDATE ${clients} AS c
      SET phone = v.phone
      FROM (SELECT unnest(ARRAY[${emailsSql}]::text[]) AS email, unnest(ARRAY[${phonesSql}]::text[]) AS phone) AS v
      WHERE c.email = v.email
    `);
    matched += result.rowCount ?? 0;
  }

  return { submitted: cleaned.length, matched };
}
