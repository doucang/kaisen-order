import { sql } from "drizzle-orm";
import type { DB } from "./client";
import { batchItems, batches, products, staff, stores } from "./schema";
import { hashPin } from "@/core/auth";
import { localParts } from "@/core/time";
import type { StoreSettings } from "@/core/types";

export const SAMPLE_SETTINGS: StoreSettings = {
  timezone: "Asia/Kuala_Lumpur",
  currency: "RM",
  openTime: "10:00",
  closeTime: "20:00",
  sameDayLeadMin: 45,
  sameDayPaused: false,
  pickupSlots: ["12:00-14:00", "17:00-20:00"],
  deliverySlots: ["11:00-13:00", "17:00-19:00"],
  pickupSlotCapacity: 20,
  deliverySlotCapacity: 8,
  zones: [
    { id: "near", nameZh: "近区", nameEn: "Nearby", postcodes: ["55100", "55200", "50450", "50400"], feeCents: 800 },
    { id: "far", nameZh: "远区", nameEn: "Further out", postcodes: ["5*", "6*"], feeCents: 1500 },
  ],
  deliveryMinCents: 5000,
  freeDeliveryMinCents: null, // the customer always pays the delivery fee unless the store sets a threshold
  cashDeliveryCapCents: 15000,
  // Courier delivery priced per address. Where the driver collects is set in the back office.
  delivery: { pricing: "quote", maxKm: 0, serviceType: "MOTORCYCLE" },
  acceptCash: false,
  holdMinutes: 15,
  noticeZh: "刺身为生食，收到后请立即冷藏，并在当天食用。",
  noticeEn: "Sashimi is raw. Keep it chilled and eat it the same day.",
  whatsapp: "", // the store's own number, set in the back office
  heroImage: "/img/hero.jpg",
  gallery: ["/img/arrival-1.jpg", "/img/arrival-2.jpg", "/img/arrival-3.jpg", "/img/arrival-4.jpg", "/img/arrival-5.jpg"],
};

function addDays(date: string, n: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * Sample data so the app can be tried with no setup. Names, prices, limits,
 * slots and zones are placeholders to be replaced before opening.
 * Sample owner PIN: 1234, unless SEED_OWNER_PIN is set. Anything reachable
 * from the internet must set it.
 */
export async function seedIfEmpty(db: DB, now = new Date()) {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(stores);
  if (n > 0) return;
  const [store] = await db.insert(stores).values({
    slug: "kaisen", nameZh: "海鲜点单（示例店）", nameEn: "Kaisen Order (sample store)", settings: SAMPLE_SETTINGS,
  }).returning();
  const sid = store.id;
  const rice = [{ id: "wasabi", nameZh: "芥末", nameEn: "Wasabi", required: false, multi: true,
    choices: [{ id: "none", nameZh: "不要芥末", nameEn: "No wasabi", priceCents: 0 }] }];
  const pack = [{ id: "pack", nameZh: "加购", nameEn: "Add-ons", required: false, multi: true,
    choices: [{ id: "ice", nameZh: "加强保冷冰袋", nameEn: "Extra ice pack", priceCents: 200 }] }];
  const rows = await db.insert(products).values([
    { storeId: sid, sort: 1, category: "bowl", nameZh: "招牌三色盖饭", nameEn: "Signature three-fish rice bowl", descZh: "鰤鱼、三文鱼、真鲷，饭和鱼分开装", descEn: "Yellowtail, salmon and sea bream; rice packed separately", priceCents: 3400, image: "/img/buri.jpg", sellPreorder: true, sellSameday: true, sameDayStock: 12, options: rice },
    { storeId: sid, sort: 2, category: "bowl", nameZh: "炙烤比目鱼鳍边饭", nameEn: "Seared engawa rice bowl", descZh: "喷枪炙烤鳍边，淋酱汁，配姜片", descEn: "Torched flounder fin with sauce and ginger", priceCents: 3000, image: "/img/engawa.jpg", sellPreorder: true, sellSameday: true, sameDayStock: 8, options: rice },
    { storeId: sid, sort: 3, category: "box", nameZh: "双人刺身盒", nameEn: "Sashimi box for two", descZh: "3 到 4 种鱼，垫冰袋", descEn: "3 to 4 kinds of fish, packed on ice", priceCents: 9800, image: "/img/family.jpg", sellPreorder: true, sellSameday: true, sameDayStock: 5, options: pack },
    { storeId: sid, sort: 4, category: "box", nameZh: "家庭手卷盒", nameEn: "Family hand-roll box", descZh: "刺身、醋饭、海苔，自己卷，3 到 4 人份", descEn: "Sashimi, sushi rice and nori to roll yourself; serves 3 to 4", priceCents: 13800, image: "/img/madai.jpg", sellPreorder: true, sellSameday: false, options: pack },
    { storeId: sid, sort: 5, category: "limited", nameZh: "本批限量：金目鲷刺身", nameEn: "This batch only: kinmedai sashimi", descZh: "5 片，带皮炙烤", descEn: "5 slices, skin seared", priceCents: 5200, image: "/img/duo.jpg", sellPreorder: true, sellSameday: false },
    { storeId: sid, sort: 6, category: "limited", nameZh: "本批限量：富士山三文鱼刺身", nameEn: "This batch only: Mt Fuji salmon sashimi", descZh: "5 片", descEn: "5 slices", priceCents: 4000, image: "/img/don.jpg", sellPreorder: true, sellSameday: false },
    { storeId: sid, sort: 9, category: "addon", nameZh: "加购：醋饭", nameEn: "Add-on: sushi rice", descZh: "搭配刺身盒", descEn: "Goes with the sashimi boxes", priceCents: 300, image: "/img/rice.jpg", sellPreorder: true, sellSameday: true },
  ]).returning();
  const today = localParts(now, SAMPLE_SETTINGS.timezone).date;
  const arrive = addDays(today, 3);
  const [batch] = await db.insert(batches).values({
    storeId: sid, nameZh: "本周到货", nameEn: "This week's arrival", arriveDate: arrive,
    cutoffAt: new Date(new Date(addDays(today, 2) + "T12:00:00Z").getTime()), // 20:00 local two days from now
    fulfilDates: [arrive, addDays(arrive, 1)],
  }).returning();
  const quota = [30, 20, 15, 10, 12, 16, 40];
  await db.insert(batchItems).values(rows.map((p, i) => ({ batchId: batch.id, productId: p.id, quota: quota[i] })));
  await db.insert(staff).values([
    { storeId: sid, name: "owner", role: "owner", pinHash: hashPin(process.env.SEED_OWNER_PIN || "1234") },
  ]);
}
