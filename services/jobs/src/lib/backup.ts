import "server-only";
import { getTableColumns, getTableName, sql, type Table } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { ensureDefaults } from "@/db/defaults";

export const BACKUP_FORMAT = "career-command-centre/backup@2";
const ACCEPTED = new Set(["career-command-centre/backup@1", BACKUP_FORMAT]);

/** Tables in insert order (parents before children). Keys are the JSON property names. */
const TABLES = {
  candidateProfile: schema.candidateProfile,
  searchPreferences: schema.searchPreferences,
  searchCategories: schema.searchCategories,
  companies: schema.companies,
  jobSources: schema.jobSources,
  jobs: schema.jobs,
  jobMatches: schema.jobMatches,
  savedJobs: schema.savedJobs,
  resumes: schema.resumes,
  applications: schema.applications,
  applicationEvents: schema.applicationEvents,
  interviews: schema.interviews,
  generatedDocuments: schema.generatedDocuments,
  notifications: schema.notifications,
  scanRuns: schema.scanRuns,
} satisfies Record<string, Table>;
type TableKey = keyof typeof TABLES;

/** Everything in the database, including resume files (base64), as one JSON document. */
export async function buildBackup() {
  const db = await getDb();
  const out: Record<string, unknown> = {
    exportedAt: new Date().toISOString(),
    format: BACKUP_FORMAT,
    note: "Complete backup. Restore it from Settings → Data. Contains personal data — store it securely.",
  };
  for (const [key, table] of Object.entries(TABLES) as [TableKey, Table][]) {
    const rows = (await db.select().from(table as typeof schema.jobs)) as Record<string, unknown>[];
    out[key] =
      key === "resumes"
        ? rows.map(({ fileData, ...r }) => ({ ...r, fileData: fileData ? Buffer.from(fileData as Uint8Array).toString("base64") : null }))
        : rows;
  }
  return out;
}

/** Convert JSON values back to what each column expects (Date for timestamps, Buffer for bytea). */
function reviveRow(table: Table, row: Record<string, unknown>) {
  const cols = getTableColumns(table);
  const out: Record<string, unknown> = {};
  for (const [prop, col] of Object.entries(cols)) {
    if (!(prop in row)) continue;
    const v = row[prop];
    if (v == null) out[prop] = null;
    else if (col.columnType === "PgTimestamp") {
      const d = new Date(v as string);
      if (isNaN(d.getTime())) throw new Error(`Invalid date in ${getTableName(table)}.${prop}`);
      out[prop] = d;
    } else if (col.getSQLType() === "bytea") out[prop] = Buffer.from(String(v), "base64");
    else out[prop] = v;
  }
  return out;
}

export type RestoreSummary = Record<string, number>;

/**
 * Replace ALL data with the backup's contents, in one transaction: if any row fails, nothing changes.
 * Validates the whole file before touching the database.
 */
export async function restoreBackup(data: unknown): Promise<RestoreSummary> {
  if (!data || typeof data !== "object") throw new Error("Not a backup file.");
  const b = data as Record<string, unknown>;
  if (!ACCEPTED.has(String(b.format))) throw new Error("Unrecognised backup format. Use a file exported from Settings → Data.");
  for (const key of Object.keys(TABLES)) {
    if (b[key] != null && !Array.isArray(b[key])) throw new Error(`Backup section "${key}" is malformed.`);
  }
  if (!Array.isArray(b.candidateProfile) || !Array.isArray(b.jobs)) throw new Error("Backup is missing required sections.");
  // Revive everything up front so a bad value aborts before any data is deleted.
  const revived = {} as Record<TableKey, Record<string, unknown>[]>;
  for (const [key, table] of Object.entries(TABLES) as [TableKey, Table][]) {
    revived[key] = ((b[key] as Record<string, unknown>[] | undefined) ?? []).map((r) => reviveRow(table, r));
  }

  const db = await getDb();
  const summary: RestoreSummary = {};
  await db.transaction(async (tx) => {
    const names = Object.values(TABLES).map((t) => `"${getTableName(t)}"`);
    await tx.execute(sql.raw(`truncate table ${names.join(", ")} restart identity cascade`));
    for (const [key, table] of Object.entries(TABLES) as [TableKey, Table][]) {
      const rows = revived[key];
      for (let i = 0; i < rows.length; i += 200) {
        await tx.insert(table as typeof schema.jobs).values(rows.slice(i, i + 200) as (typeof schema.jobs.$inferInsert)[]);
      }
      summary[key] = rows.length;
      // Keep serial sequences ahead of the restored ids.
      const cols = getTableColumns(table);
      if (cols.id?.columnType === "PgSerial") {
        const name = getTableName(table);
        await tx.execute(
          sql.raw(`select setval(pg_get_serial_sequence('"${name}"', 'id'), coalesce((select max(id) from "${name}"), 1), (select max(id) from "${name}") is not null)`),
        );
      }
    }
  });
  // A backup from an older version may lack newer job sources or settings rows.
  await ensureDefaults(db);
  return summary;
}
