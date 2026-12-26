import fs from "node:fs";
import path from "node:path";
import type { DB } from "@/db/client";
import { kvGet, kvSet } from "./kv";
import { backupDir, dataPath } from "./paths";
import { localParts } from "./time";

export interface BackupInfo { at: string; file: string; bytes: number }

/** Copies kept. One a day, so this is two weeks. */
const KEEP = 14;
const NAME = /^kaisen-\d{8}-\d{4}\.tar\.gz$/;

interface Embedded { dumpDataDir(compression?: "gzip" | "none" | "auto"): Promise<Blob> }
const embedded = (db: DB): Embedded | null => {
  const c = (db as unknown as { $client?: Partial<Embedded> }).$client;
  return c && typeof c.dumpDataDir === "function" ? (c as Embedded) : null;
};

/** False when the data lives on a separate database server, which keeps its own backups. */
export const canBackup = (db: DB) => embedded(db) !== null;

/**
 * Write a full copy of the embedded database to the backup folder, with any
 * uploaded photos beside it, and drop copies older than two weeks.
 * The copy is taken through the database itself, so it is consistent even
 * while orders are coming in.
 */
export async function runBackup(db: DB, timeZone: string, now = new Date(), dir = backupDir()): Promise<BackupInfo | null> {
  const client = embedded(db);
  if (!client) return null;
  fs.mkdirSync(dir, { recursive: true });
  const p = localParts(now, timeZone);
  const hhmm = String(Math.floor(p.minutes / 60)).padStart(2, "0") + String(p.minutes % 60).padStart(2, "0");
  const file = `kaisen-${p.date.replaceAll("-", "")}-${hhmm}.tar.gz`;
  const bytes = Buffer.from(await (await client.dumpDataDir("gzip")).arrayBuffer());
  // Written under another name first: a copy cut short by a power failure must not look like a good one.
  const tmp = path.join(dir, file + ".part");
  fs.writeFileSync(tmp, bytes, { mode: 0o600 });
  fs.renameSync(tmp, path.join(dir, file));

  const uploads = dataPath("uploads");
  if (fs.existsSync(uploads)) fs.cpSync(uploads, path.join(dir, "uploads"), { recursive: true, force: false, errorOnExist: false });

  const old = fs.readdirSync(dir).filter((f) => NAME.test(f)).sort().reverse().slice(KEEP);
  for (const f of old) fs.rmSync(path.join(dir, f), { force: true });

  const info: BackupInfo = { at: now.toISOString(), file, bytes: bytes.length };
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
