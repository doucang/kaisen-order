import { afterAll } from "vitest";
import { Pool } from "pg";
import { createPgliteDb, createPostgresDb, type DB } from "@/db/client";

/** Set to a Postgres server's address (a user who may create databases) to run every test against a real server. */
export const SERVER = process.env.TEST_DATABASE_URL;

const open: { db: DB; name: string }[] = [];
let n = 0;

const admin = async (sql: string) => {
  const p = new Pool({ connectionString: SERVER, max: 1 });
  try { await p.query(sql); } finally { await p.end(); }
};
const drop = async () => {
  for (const { db, name } of open.splice(0)) {
    await (db as unknown as { $client: Pool }).$client.end();
    await admin(`drop database if exists "${name}"`);
  }
};

/** A fresh, empty database: in memory, or a new one on TEST_DATABASE_URL's server. */
export async function createTestDb(): Promise<DB> {
  if (!SERVER) return createPgliteDb();
  await drop();
  const name = `kaisen_test_${process.pid}_${n++}`;
  await admin(`create database "${name}"`);
  const url = new URL(SERVER);
  url.pathname = "/" + name;
  const db = await createPostgresDb(url.toString());
  open.push({ db, name });
  return db;
}

afterAll(drop);
