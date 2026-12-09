/**
 * One-time move of this app's data from the embedded PGlite folder into a regular PostgreSQL schema
 * (the hub's shared database). Stop the app first: PGlite is single-process.
 *
 *   PGLITE_DIR=<folder> TARGET_DATABASE_URL=<postgres url> DATABASE_SCHEMA=hub_jobs \
 *   DATABASE_CA_FILE=<ca bundle> npx tsx scripts/copy-pglite-to-postgres.ts [--replace]
 *
 * Creates the schema and tables (the app's migrations), then copies every table in ONE transaction:
 * foreign keys dropped, rows copied (COPY), foreign keys re-added (which re-checks every row),
 * sequences moved past the copied ids, row counts compared. Any error or mismatch rolls it all back.
 * Refuses to touch a target that already has rows unless --replace. Prints no data and no password.
 */
import path from "node:path";
import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd());

async function main() {
  const target = process.env.TARGET_DATABASE_URL;
  const dir = process.env.PGLITE_DIR;
  if (!target || !dir) throw new Error("Set PGLITE_DIR and TARGET_DATABASE_URL.");
  const replace = process.argv.includes("--replace");

  const { PGlite } = await import("@electric-sql/pglite");
  const postgres = (await import("postgres")).default;
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const { postgresOptions, migratePostgres, dbSchema } = await import("../src/db/postgres-options");
  const schema = dbSchema();
  if (schema === "public") throw new Error("Set DATABASE_SCHEMA (e.g. hub_jobs).");

  const started = Date.now();
  const src = new PGlite(dir);
  const { url, options } = postgresOptions(target);
  const dst = postgres(url, { ...options, max: 1, onnotice: () => {} });
  try {
    await migratePostgres(drizzle(dst), dst, path.join(process.cwd(), "drizzle"));
    for (const s of ["SET TimeZone = 'UTC'", "SET DateStyle = 'ISO, MDY'", "SET extra_float_digits = 3"]) await src.exec(s);

    const tablesQ = (ns: string) =>
      `select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = '${ns}' and c.relkind in ('r', 'p') and c.relname <> '__drizzle_migrations' order by 1`;
    const colsQ = (ns: string, t: string) =>
      `select a.attname as name, format_type(a.atttypid, a.atttypmod) as type from pg_attribute a
       where a.attrelid = '"${ns}"."${t}"'::regclass and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
       order by a.attnum`;
    const srcTables = (await src.query<{ t: string }>(tablesQ("public"))).rows.map((r) => r.t);
    const dstTables = (await dst.unsafe(tablesQ(schema))).map((r) => r.t as string);
    const missing = srcTables.filter((t) => !dstTables.includes(t));
    if (missing.length) throw new Error(`Target lacks tables ${missing.join(", ")}`);

    const plan: { table: string; cols: string[] }[] = [];
    for (const t of srcTables) {
      const norm = (rows: { name: string; type: string }[], ns: string) =>
        rows.map((r) => `${r.name}:${r.type.replaceAll(`${ns}.`, "")}`).sort().join(",");
      const sc = (await src.query<{ name: string; type: string }>(colsQ("public", t))).rows;
      const dc = (await dst.unsafe(colsQ(schema, t))) as unknown as { name: string; type: string }[];
      if (norm(sc, "public") !== norm(dc, schema)) throw new Error(`Column mismatch in ${t}`);
      plan.push({ table: t, cols: dc.map((c) => c.name) });
    }
    console.log(`${plan.length} tables to copy (PGlite -> ${schema}); structures match.`);

    await dst.begin(async (tx) => {
      for (const s of ["SET LOCAL TimeZone = 'UTC'", "SET LOCAL DateStyle = 'ISO, MDY'"]) await tx.unsafe(s);
      const busy: string[] = [];
      for (const { table } of plan) {
        const [{ any }] = await tx.unsafe(`select exists(select 1 from "${schema}"."${table}") as any`);
        if (any) busy.push(table);
      }
      if (busy.length && !replace) throw new Error(`Target already has rows in ${busy.join(", ")}; nothing changed. Use --replace.`);
      if (busy.length) await tx.unsafe(`truncate ${plan.map((p) => `"${schema}"."${p.table}"`).join(", ")} restart identity`);  // all of them at once: no CASCADE, so a table outside this schema that points here makes it fail instead of emptying it

      const fks = (await tx.unsafe(
        `select conrelid::regclass::text as rel, conname as name, pg_get_constraintdef(oid) as def
         from pg_constraint where contype = 'f' and connamespace = '"${schema}"'::regnamespace`,
      )) as unknown as { rel: string; name: string; def: string }[];
      for (const fk of fks) await tx.unsafe(`alter table ${fk.rel} drop constraint "${fk.name}"`);

      let total = 0;
      for (const { table, cols } of plan) {
        const list = cols.map((c) => `"${c}"`).join(", ");
        const out = await src.query(`COPY (SELECT ${list} FROM public."${table}") TO '/dev/blob'`);
        const data = out.blob ? Buffer.from(await out.blob.arrayBuffer()) : Buffer.alloc(0);
        if (data.length) {
          const stream = await tx.unsafe(`copy "${schema}"."${table}" (${list}) from stdin`).writable();
          await new Promise<void>((resolve, reject) => {
            stream.on("error", reject);
            stream.on("finish", () => resolve());
            stream.end(data);
          });
        }
        const [{ n: nSrc }] = (await src.query<{ n: number }>(`select count(*)::int as n from public."${table}"`)).rows;
        const [{ n: nDst }] = await tx.unsafe(`select count(*)::int as n from "${schema}"."${table}"`);
        if (nSrc !== nDst) throw new Error(`Row count differs in ${table}: ${nSrc} vs ${nDst}`);
        total += nDst;
        console.log(`  ${table.padEnd(28)} ${String(nDst).padStart(8)} rows  ${(data.length / 1e6).toFixed(1).padStart(6)} MB`);
      }
      for (const fk of fks) await tx.unsafe(`alter table ${fk.rel} add constraint "${fk.name}" ${fk.def}`);

      const seqs = (await tx.unsafe(
        `select c.relname as t, a.attname as col, pg_get_serial_sequence(quote_ident(n.nspname) || '.' || quote_ident(c.relname), a.attname) as seq
         from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = '${schema}' and c.relkind in ('r', 'p') and a.attnum > 0 and not a.attisdropped
           and c.relname <> '__drizzle_migrations'`,
      )) as unknown as { t: string; col: string; seq: string | null }[];
      let moved = 0;
      for (const s of seqs) {
        if (!s.seq) continue;
        await tx.unsafe(`select setval('${s.seq}', coalesce((select max("${s.col}") from "${schema}"."${s.t}"), 0) + 1, false)`);
        moved++;
      }
      console.log(`foreign keys re-checked: ${fks.length} | sequences moved: ${moved} | rows: ${total} | all counts equal`);
    });
    console.log(`committed in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
  } finally {
    await dst.end();
    await src.close();
  }
}

main().catch((err) => {
  console.error("Copy failed (no rows were written to the target):", err instanceof Error ? err.message : err);
  process.exit(1);
});
