import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { DB } from "@/db/client";
import { batchItems, batches, orders, products, stores } from "@/db/schema";
import { SLOT_STATUSES, type Store } from "./orders";
import { hm, localParts, slotStart } from "./time";
import type { OptionGroup, StoreSettings } from "./types";

export interface MenuProduct {
  id: number; nameZh: string; nameEn: string; descZh: string; descEn: string;
  priceCents: number; image: string | null; category: string; options: OptionGroup[];
  /** Units still available; null means not limited. */
  left: number | null;
}

export interface Menu {
  store: { slug: string; nameZh: string; nameEn: string; settings: StoreSettings };
  today: string;
  sameday: { state: "open" | "paused" | "closed" | "no_slots"; products: MenuProduct[]; pickupSlots: string[]; deliverySlots: string[] };
  preorder: null | {
    batchId: number; nameZh: string; nameEn: string; arriveDate: string; cutoffAt: string;
    fulfilDates: string[]; products: MenuProduct[];
  };
  /** Orders already taken per "date|fulfil|slot". */
  slotUsage: Record<string, number>;
}

export async function getStore(db: DB, slug: string): Promise<Store | undefined> {
  const [s] = await db.select().from(stores).where(eq(stores.slug, slug));
  return s;
}

/** Everything the customer page needs, as of `now`. */
export async function getMenu(db: DB, store: Store, now = new Date()): Promise<Menu> {
  const s = store.settings;
  const local = localParts(now, s.timezone);
  const all = await db.select().from(products)
    .where(and(eq(products.storeId, store.id), eq(products.active, true))).orderBy(asc(products.sort), asc(products.id));
  const base = (p: (typeof all)[number]) => ({
    id: p.id, nameZh: p.nameZh, nameEn: p.nameEn, descZh: p.descZh, descEn: p.descEn,
    priceCents: p.priceCents, image: p.image, category: p.category, options: p.options,
  });

  const [batch] = await db.select().from(batches)
    .where(and(eq(batches.storeId, store.id), eq(batches.status, "open"), sql`${batches.cutoffAt} > ${now.toISOString()}`))
    .orderBy(asc(batches.cutoffAt)).limit(1);

  let preorder: Menu["preorder"] = null;
  if (batch) {
    const items = await db.select().from(batchItems).where(eq(batchItems.batchId, batch.id));
    const leftBy = new Map(items.map((i) => [i.productId, Math.max(i.quota - i.reserved, 0)]));
    preorder = {
      batchId: batch.id, nameZh: batch.nameZh, nameEn: batch.nameEn, arriveDate: batch.arriveDate,
      cutoffAt: batch.cutoffAt.toISOString(), fulfilDates: batch.fulfilDates,
      products: all.filter((p) => p.sellPreorder && leftBy.has(p.id)).map((p) => ({ ...base(p), left: leftBy.get(p.id)! })),
    };
  }

  const dates = [local.date, ...(preorder?.fulfilDates ?? [])];
  const used = await db.select({ d: orders.fulfilDate, f: orders.fulfil, s: orders.slot, n: sql<number>`count(*)::int` })
    .from(orders).where(and(eq(orders.storeId, store.id), inArray(orders.fulfilDate, dates), inArray(orders.status, SLOT_STATUSES)))
    .groupBy(orders.fulfilDate, orders.fulfil, orders.slot);
  const slotUsage: Record<string, number> = {};
  for (const u of used) slotUsage[`${u.d}|${u.f}|${u.s}`] = u.n;

  const okSlot = (fulfil: "pickup" | "delivery", cap: number) => (slot: string) =>
    slotStart(slot) >= local.minutes + s.sameDayLeadMin && (slotUsage[`${local.date}|${fulfil}|${slot}`] ?? 0) < cap;
  const pickupSlots = s.pickupSlots.filter(okSlot("pickup", s.pickupSlotCapacity));
  const deliverySlots = s.deliverySlots.filter(okSlot("delivery", s.deliverySlotCapacity));
  const state: Menu["sameday"]["state"] = s.sameDayPaused ? "paused"
    : local.minutes < hm(s.openTime) || local.minutes >= hm(s.closeTime) ? "closed"
    : pickupSlots.length + deliverySlots.length === 0 ? "no_slots" : "open";

  return {
    store: { slug: store.slug, nameZh: store.nameZh, nameEn: store.nameEn, settings: publicSettings(s) },
    today: local.date,
    sameday: {
      state, pickupSlots, deliverySlots,
      products: all.filter((p) => p.sellSameday).map((p) => ({ ...base(p), left: p.sameDayStock })),
    },
    preorder, slotUsage,
  };
}

/**
 * The settings a customer's page may carry. The page is public and its data
 * can be read by anyone, so who hands the goods to the driver, and on what
 * number, stays on the server.
 */
export function publicSettings(s: StoreSettings): StoreSettings {
  if (!s.delivery) return s;
  const { pickup, ...delivery } = s.delivery;
  void pickup;
  return { ...s, delivery };
}
