import fs from "node:fs";
import path from "node:path";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { dataPath } from "@/core/paths";
import * as schema from "./schema";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DB = PgDatabase<any, typeof schema>;

const MIGRATIONS = path.join(process.cwd(), "drizzle");

/** In-memory or file-backed embedded Postgres (PGlite). Used for tests and local runs. */
export async function createPgliteDb(dataDir?: string): Promise<DB> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  if (dataDir) fs.mkdirSync(path.dirname(dataDir), { recursive: true });
  const client = dataDir ? new PGlite(dataDir) : new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS });
  return db as unknown as DB;
}

/** A Postgres server. */
export async function createPostgresDb(url: string): Promise<DB> {
  const { Pool } = await import("pg");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const { migrate } = await import("drizzle-orm/node-postgres/migrator");
  const db = drizzle(new Pool({ connectionString: url, max: 5 }), { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS });
  return db as unknown as DB;
}

const g = globalThis as unknown as { __kaisenDb?: Promise<DB> };

/**
 * One database handle per server process. With DATABASE_URL set it is a real
 * Postgres server; without it, an embedded database kept in the data folder
 * (.data/, or DATA_DIR) so the app runs with no setup. Migrations are applied
 * on first use.
 */
export function getDb(): Promise<DB> {
  if (!g.__kaisenDb) {
    const url = process.env.DATABASE_URL;
    g.__kaisenDb = (url ? createPostgresDb(url) : createPgliteDb(dataPath("pg")))
      .then(async (db) => {
        if (!url) {
          const { seedIfEmpty } = await import("./seed");
          await seedIfEmpty(db);
        }
        return db;
      });
    // A failed start must not be remembered, or every later request fails too.
    g.__kaisenDb.catch(() => { g.__kaisenDb = undefined; });
  }
  return g.__kaisenDb;
}
