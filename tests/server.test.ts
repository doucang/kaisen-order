import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createPgliteDb, type DB } from "@/db/client";
import { seedIfEmpty } from "@/db/seed";
import { batchItems, batches, orders, products } from "@/db/schema";
import { runBackup } from "@/core/backup";
import { placeOrder } from "@/core/orders";
import { OrderError } from "@/core/types";
import { SERVER, createTestDb } from "./db";

const NOW = new Date("2026-12-22T06:00:00Z");
const TZ = "Asia/Kuala_Lumpur";

async function order(db: DB, i: number) {
  const [b] = await db.select().from(batches);
  const [p] = await db.select().from(products).where(eq(products.id, 5));
  return placeOrder(db, "kaisen", {
    channel: "preorder", batchId: b.id, fulfil: "pickup", fulfilDate: b.fulfilDates[0], slot: "12:00-14:00",
    items: [{ productId: p.id, qty: 1 }], name: "测试 " + i, phone: "0125550" + String(100 + i), payMethod: "online",
  }, NOW);
}

// Only a real server handles customers side by side; the embedded database takes them one at a time.
describe.skipIf(!SERVER)("on a Postgres server", () => {
  let db: DB;
  beforeEach(async () => { db = await createTestDb(); await seedIfEmpty(db, NOW); });

  it("never sells more than the limit when many customers order at the same moment", async () => {
    await db.update(batchItems).set({ quota: 7, reserved: 0 }).where(eq(batchItems.productId, 5));
    const got = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => order(db, i)));
    const no = got.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    expect(got.length - no.length).toBe(7);
    for (const r of no) expect(r.reason).toBeInstanceOf(OrderError);
    expect((await db.select().from(batchItems).where(eq(batchItems.productId, 5)))[0].reserved).toBe(7);
    const codes = (await db.select().from(orders)).map((o) => o.code);
    expect(new Set(codes).size).toBe(7);
  });

  it("takes in a backup of the embedded database, keeps numbering, and can be backed up and restored itself", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaisen-move-"));
    try {
      const old = await createPgliteDb();
      await seedIfEmpty(old, NOW);
      for (let i = 0; i < 3; i++) await order(old, i);
      const before = await old.select().from(orders).orderBy(orders.id);
      const file = path.join(dir, (await runBackup(old, TZ, NOW, dir))!.file);

      const target = await createTestDb();
      const url = (target as unknown as { $client: { options: { connectionString: string } } }).$client.options.connectionString;
      const run = (script: string, f: string) =>
        execFileSync("node", [`scripts/${script}`, f], { env: { ...process.env, DATABASE_URL: url, BACKUP_DIR: dir }, stdio: "pipe" }).toString();
      run("move-to-postgres.mjs", file);
      expect(await target.select().from(orders).orderBy(orders.id)).toEqual(before);
      expect((await order(target, 9)).order.id).toBe(before.at(-1)!.id + 1);
      expect(() => run("move-to-postgres.mjs", file)).toThrow(/must be empty/);

      const copy = await runBackup(target, TZ, new Date(NOW.getTime() + 60_000), dir);
      expect(copy?.file).toBe("kaisen-20261222-1401.dump");
      await order(target, 10);
      run("restore.mjs", path.join(dir, copy!.file));
      expect(await target.select().from(orders)).toHaveLength(4);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
