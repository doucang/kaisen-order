#!/usr/bin/env node
// Move the embedded database to a Postgres server:
//   DATABASE_URL=... node scripts/move-to-postgres.mjs <backups/kaisen-YYYYMMDD-HHmm.tar.gz>
// Reads a backup file, so the original database is never opened. The target must
// hold no store yet. Everything is copied in one transaction and compared before
// it is kept: either all of it arrives or nothing does.
// Uploaded photos and receipts are plain files: copy DATA_DIR/uploads and DATA_DIR/receipts yourself.
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzleLite } from "drizzle-orm/pglite";
import { migrate as migrateLite } from "drizzle-orm/pglite/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

const file = process.argv[2];
const url = process.env.DATABASE_URL;
if (!file || !fs.existsSync(file) || !url) {
  console.error("Usage: DATABASE_URL=... node scripts/move-to-postgres.mjs <backup file>");
  process.exit(1);
}
const migrationsFolder = path.join(import.meta.dirname, "..", "drizzle");
const q = (name) => `"${name.replaceAll('"', '""')}"`;
const fingerprint = (t) =>
  `select count(*)::int as n, md5(coalesce(string_agg(j, '' order by j collate "C"), '')) as sum from (select row_to_json(t)::text as j from ${q(t)} t) x`;

const from = new PGlite({ loadDataDir: new Blob([fs.readFileSync(file)]) });
await migrateLite(drizzleLite(from), { migrationsFolder });
await from.exec("set timezone = 'UTC'");

const pool = new pg.Pool({ connectionString: url, max: 1 });
await migrate(drizzle(pool), { migrationsFolder });
const to = await pool.connect();
let failed = false;
try {
  await to.query("begin");
  await to.query("set local timezone = 'UTC'");

  const tables = (await from.query("select tablename from pg_tables where schemaname = 'public' order by 1")).rows.map((r) => r.tablename);
  for (const t of tables) {
    const { rows } = await to.query(`select count(*)::int as n from ${q(t)}`);
    if (rows[0].n > 0) throw new Error(`the target already has rows in ${t}; it must be empty`);
  }

  // A table goes in after the tables it points to.
  const links = (await from.query(
    "select conrelid::regclass::text as child, confrelid::regclass::text as parent from pg_constraint where contype = 'f' and conrelid <> confrelid",
  )).rows.map((l) => ({ child: l.child.replaceAll('"', ""), parent: l.parent.replaceAll('"', "") }));
  const ordered = [];
  while (ordered.length < tables.length) {
    const next = tables.filter((t) => !ordered.includes(t) && links.every((l) => l.child !== t || ordered.includes(l.parent)));
    if (next.length === 0) throw new Error("tables point at each other in a circle");
    ordered.push(...next);
  }

  for (const t of ordered) {
    const rows = (await from.query(`select row_to_json(t)::text as j from ${q(t)} t`)).rows;
    for (let i = 0; i < rows.length; i += 500) {
      await to.query(`insert into ${q(t)} select * from json_populate_recordset(null::${q(t)}, $1::json)`,
        [`[${rows.slice(i, i + 500).map((r) => r.j).join(",")}]`]);
    }
    const a = (await from.query(fingerprint(t))).rows[0];
    const b = (await to.query(fingerprint(t))).rows[0];
    if (a.n !== b.n || a.sum !== b.sum) throw new Error(`${t} does not match after copying (${a.n} rows before, ${b.n} after)`);
    console.log(`${t}: ${b.n}`);
  }

  // New rows must continue after the copied ones.
  const seqs = (await to.query(
    `select table_name as t, column_name as c from information_schema.columns
     where table_schema = 'public' and pg_get_serial_sequence(quote_ident(table_name), column_name) is not null`,
  )).rows;
  for (const { t, c } of seqs) {
    await to.query(`select setval(pg_get_serial_sequence($1, $2), greatest((select coalesce(max(${q(c)}), 0) from ${q(t)}), 1), exists(select 1 from ${q(t)}))`, [q(t), c]);
  }
  await to.query("commit");
  console.log("Moved and compared. Now copy the uploads and receipts folders, then start the site with DATABASE_URL set.");
} catch (e) {
  failed = true;
  await to.query("rollback").catch(() => {});
  console.error("Nothing was moved:", e instanceof Error ? e.message : e);
} finally {
  to.release();
  await pool.end();
  await from.close();
}
process.exit(failed ? 1 : 0);
