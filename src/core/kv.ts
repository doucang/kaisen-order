import { eq } from "drizzle-orm";
import type { DB } from "@/db/client";
import { kv } from "@/db/schema";

type Conn = Pick<DB, "select" | "insert">;

export async function kvGet<T>(db: Conn, key: string): Promise<T | undefined> {
  const [r] = await db.select().from(kv).where(eq(kv.key, key));
  return r?.value as T | undefined;
}

export async function kvSet(db: Conn, key: string, value: unknown) {
  await db.insert(kv).values({ key, value }).onConflictDoUpdate({ target: kv.key, set: { value, updatedAt: new Date() } });
}
