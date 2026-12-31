import path from "node:path";

/**
 * Where the site keeps what it must not lose: the embedded database, the key
 * that signs sessions, and uploaded photos. DATA_DIR moves it out of the code
 * folder, so a fresh checkout or a synced folder cannot damage it.
 */
export function dataDir(): string {
  const d = process.env.DATA_DIR?.trim();
  return d ? path.resolve(d) : path.join(process.cwd(), ".data");
}
export const dataPath = (...parts: string[]) => path.join(dataDir(), ...parts);

/** Daily copies of the database. Best kept on another disk, or in a folder that is synced elsewhere. */
export function backupDir(): string {
  const d = process.env.BACKUP_DIR?.trim();
  return d ? path.resolve(d) : dataPath("backups");
}
