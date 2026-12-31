import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { DB } from "@/db/client";
import { kvGet, kvSet } from "./kv";
import { backupDir, dataPath } from "./paths";
import { localParts } from "./time";

export interface BackupInfo { at: string; file: string; bytes: number }

/** Copies kept. One a day, so this is two weeks. */
const KEEP = 14;
const NAME = /^kaisen-\d{8}-\d{4}\.(tar\.gz|dump)$/;

interface Embedded { dumpDataDir(compression?: "gzip" | "none" | "auto"): Promise<Blob> }
const embedded = (db: DB): Embedded | null => {
  const c = (db as unknown as { $client?: Partial<Embedded> }).$client;
  return c && typeof c.dumpDataDir === "function" ? (c as Embedded) : null;
};

/** Connection string of the Postgres server behind this handle, when there is one. */
const server = (db: DB): string | null => {
  const c = (db as unknown as { $client?: { options?: { connectionString?: string } } }).$client;
  return c?.options?.connectionString ?? null;
};

/**
 * pg_dump makes the copy. It must be at least as new as the server. The
 * connection string goes in the environment: arguments show in the process list.
 */
async function dumpServer(url: string, file: string) {
  const u = new URL(url);
  const env: NodeJS.ProcessEnv = { ...process.env, PGDATABASE: decodeURIComponent(u.pathname.slice(1)), PGUSER: decodeURIComponent(u.username) };
  const host = u.searchParams.get("host") ?? u.hostname;
  if (host) env.PGHOST = host;
  const port = u.searchParams.get("port") ?? u.port;
  if (port) env.PGPORT = port;
  if (u.password) env.PGPASSWORD = decodeURIComponent(u.password);
  const ssl = u.searchParams.get("sslmode");
  if (ssl) env.PGSSLMODE = ssl;
  await promisify(execFile)("pg_dump", ["--format=custom", "--no-owner", "--no-privileges", `--file=${file}`], { env, timeout: 10 * 60_000 });
  fs.chmodSync(file, 0o600);
}

export const canBackup = (db: DB) => embedded(db) !== null || server(db) !== null;

/**
 * Write a full copy of the database to the backup folder, with any uploaded
 * photos beside it, and drop copies older than two weeks. The copy is taken
 * through the database itself, so it is consistent even while orders are
 * coming in: .tar.gz from the embedded database, .dump from a Postgres server.
 */
export async function runBackup(db: DB, timeZone: string, now = new Date(), dir = backupDir()): Promise<BackupInfo | null> {
  const client = embedded(db);
  const url = client ? null : server(db);
  if (!client && !url) return null;
  fs.mkdirSync(dir, { recursive: true });
  const p = localParts(now, timeZone);
  const hhmm = String(Math.floor(p.minutes / 60)).padStart(2, "0") + String(p.minutes % 60).padStart(2, "0");
  const file = `kaisen-${p.date.replaceAll("-", "")}-${hhmm}.${client ? "tar.gz" : "dump"}`;
  // Written under another name first: a copy cut short by a power failure must not look like a good one.
  const tmp = path.join(dir, file + ".part");
  fs.rmSync(tmp, { force: true });
  if (client) fs.writeFileSync(tmp, Buffer.from(await (await client.dumpDataDir("gzip")).arrayBuffer()), { mode: 0o600 });
  else await dumpServer(url!, tmp);
  const bytes = fs.statSync(tmp).size;
  fs.renameSync(tmp, path.join(dir, file));

  const uploads = dataPath("uploads");
  if (fs.existsSync(uploads)) fs.cpSync(uploads, path.join(dir, "uploads"), { recursive: true, force: false, errorOnExist: false });

  const old = fs.readdirSync(dir).filter((f) => NAME.test(f)).sort().reverse().slice(KEEP);
  for (const f of old) fs.rmSync(path.join(dir, f), { force: true });

  const info: BackupInfo = { at: now.toISOString(), file, bytes };
  await kvSet(db, "backup_last", info);
  return info;
}

export const lastBackup = (db: DB) => kvGet<BackupInfo>(db, "backup_last");

/** One copy per store-local day, taken from four in the morning or as soon after as the server is running. */
export async function backupDue(db: DB, timeZone: string, now = new Date()): Promise<boolean> {
  if (!canBackup(db)) return false;
  const today = localParts(now, timeZone);
  const last = await lastBackup(db);
  if (!last) return true;
  return localParts(new Date(last.at), timeZone).date !== today.date && today.minutes >= 4 * 60;
}
