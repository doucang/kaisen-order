#!/usr/bin/env node
// Put a backup back: node scripts/restore.mjs <backup file>
// Stop the site first. A .tar.gz goes into the embedded database, whose current
// files are moved aside. A .dump goes into the server at DATABASE_URL (needs
// pg_dump and pg_restore), after a copy of what is there now.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error("Usage: node scripts/restore.mjs <backup file>");
  process.exit(1);
}
if (file.endsWith(".dump")) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL must point at the database to restore into.");
    process.exit(1);
  }
  const aside = path.join(path.dirname(path.resolve(file)), `before-restore-${new Date().toISOString().replace(/[:.]/g, "-")}.dump`);
  execFileSync("pg_dump", ["--format=custom", "--no-owner", "--no-privileges", `--file=${aside}`, `--dbname=${url}`], { stdio: "inherit" });
  fs.chmodSync(aside, 0o600);
  console.log("What was there now is in", aside);
  execFileSync("pg_restore", ["--clean", "--if-exists", "--no-owner", "--single-transaction", "--exit-on-error", `--dbname=${url}`, file], { stdio: "inherit" });
  console.log(`Restored ${path.basename(file)}. Start the site again.`);
  process.exit(0);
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
