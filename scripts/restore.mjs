#!/usr/bin/env node
// Put a backup back: node scripts/restore.mjs <backups/kaisen-YYYYMMDD-HHmm.tar.gz>
// Stop the site first. The current database is moved aside, never deleted.
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error("Usage: node scripts/restore.mjs <backup file>");
  process.exit(1);
}
const dataDir = process.env.DATA_DIR?.trim() ? path.resolve(process.env.DATA_DIR.trim()) : path.join(process.cwd(), ".data");
const pg = path.join(dataDir, "pg");
if (fs.existsSync(path.join(pg, "postmaster.pid"))) {
  console.error("The site still seems to be running on this database. Stop it first.");
  process.exit(1);
}
fs.mkdirSync(dataDir, { recursive: true });
if (fs.existsSync(pg)) {
  const aside = `${pg}.before-restore-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  fs.renameSync(pg, aside);
  console.log("Current database moved to", aside);
}
const db = new PGlite(pg, { loadDataDir: new Blob([fs.readFileSync(file)]) });
const { rows } = await db.query("select count(*)::int as n from orders");
await db.close();
console.log(`Restored ${path.basename(file)} into ${pg}: ${rows[0].n} orders. Start the site again.`);
