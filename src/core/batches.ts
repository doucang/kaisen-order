import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { DB } from "@/db/client";
import { auditLog, batchItems, batches, orders } from "@/db/schema";
import { addDays, toLocalInput, zonedToUtc } from "./time";
import { OrderError } from "./types";

export type Batch = typeof batches.$inferSelect;

export interface BatchPlan {
  nameZh: string; nameEn: string; arriveDate: string;
  /** Store-local wall time, "2027-01-06T20:00". */
  cutoffLocal: string;
  fulfilDates: string[];
}

/**
 * The arrival after `prev`: the same weekdays and the same cut-off hour, as
 * many whole weeks later as it takes for the cut-off to lie ahead.
 */
export function nextBatchPlan(prev: Pick<Batch, "nameZh" | "nameEn" | "arriveDate" | "cutoffAt" | "fulfilDates">, timeZone: string, now = new Date()): BatchPlan {
  const [cutDate, cutTime] = toLocalInput(prev.cutoffAt, timeZone).split("T");
  let weeks = 1;
  while (zonedToUtc(`${addDays(cutDate, 7 * weeks)}T${cutTime}`, timeZone).getTime() <= now.getTime() + 3600_000 && weeks < 520) weeks++;
  const shift = (d: string) => addDays(d, 7 * weeks);
  return {
    nameZh: prev.nameZh, nameEn: prev.nameEn, arriveDate: shift(prev.arriveDate),
    cutoffLocal: `${shift(cutDate)}T${cutTime}`, fulfilDates: prev.fulfilDates.map(shift),
  };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

function check(plan: BatchPlan): BatchPlan {
  const fulfilDates = [...new Set(plan.fulfilDates.map((d) => d.trim()).filter(Boolean))].sort();
  if (!DAY.test(plan.arriveDate) || !LOCAL.test(plan.cutoffLocal) || !fulfilDates.length || !fulfilDates.every((d) => DAY.test(d))) throw new OrderError("bad_batch");
  return { ...plan, nameZh: plan.nameZh.trim().slice(0, 40) || "到货", nameEn: plan.nameEn.trim().slice(0, 60) || "Arrival", fulfilDates };
}

/** The newest arrival of a store, open or closed. */
export async function latestBatch(db: DB, storeId: number): Promise<Batch | undefined> {
  const [b] = await db.select().from(batches).where(eq(batches.storeId, storeId)).orderBy(desc(batches.cutoffAt), desc(batches.id)).limit(1);
  return b;
}

/** Open an arrival for pre-order. Its limits start as a copy of the newest earlier arrival's. */
export async function openBatch(db: DB, storeId: number, timeZone: string, raw: BatchPlan, staffId: number): Promise<Batch> {
  const plan = check(raw);
  return db.transaction(async (tx) => {
    const [prev] = await tx.select().from(batches).where(eq(batches.storeId, storeId)).orderBy(desc(batches.id)).limit(1);
    const [b] = await tx.insert(batches).values({
      storeId, nameZh: plan.nameZh, nameEn: plan.nameEn, arriveDate: plan.arriveDate,
      cutoffAt: zonedToUtc(plan.cutoffLocal, timeZone), fulfilDates: plan.fulfilDates,
    }).returning();
    if (prev) {
      const items = await tx.select().from(batchItems).where(eq(batchItems.batchId, prev.id));
      if (items.length) await tx.insert(batchItems).values(items.map((i) => ({ batchId: b.id, productId: i.productId, quota: i.quota })));
    }
    await tx.insert(auditLog).values({ storeId, staffId, action: "batch_opened", detail: { batchId: b.id, ...plan } });
    return b;
  });
}

/** Change an open arrival's name, cut-off or days. A day that already has orders cannot be taken away. */
export async function editBatch(db: DB, storeId: number, timeZone: string, batchId: number, raw: BatchPlan, staffId: number) {
  const plan = check(raw);
  await db.transaction(async (tx) => {
    const [b] = await tx.select().from(batches).where(and(eq(batches.id, batchId), eq(batches.storeId, storeId))).for("update");
    if (!b) throw new OrderError("no_batch");
    const dropped = b.fulfilDates.filter((d) => !plan.fulfilDates.includes(d));
    if (dropped.length) {
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(orders).where(and(
        eq(orders.batchId, b.id), inArray(orders.fulfilDate, dropped), inArray(orders.status, ["pending_payment", "pending_confirm", "confirmed", "ready", "out_for_delivery"])));
      if (n > 0) throw new OrderError("batch_date_in_use", { dates: dropped });
    }
    await tx.update(batches).set({
      nameZh: plan.nameZh, nameEn: plan.nameEn, arriveDate: plan.arriveDate, cutoffAt: zonedToUtc(plan.cutoffLocal, timeZone), fulfilDates: plan.fulfilDates,
    }).where(eq(batches.id, b.id));
    await tx.insert(auditLog).values({ storeId, staffId, action: "batch_changed", detail: { batchId: b.id, ...plan } });
  });
}
