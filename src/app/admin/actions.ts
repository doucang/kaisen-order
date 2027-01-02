"use server";
import { headers } from "next/headers";
import { parseSizes, withSizes } from "@/core/sizes";
import { redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { getDb, type DB } from "@/db/client";
import { auditLog, batchItems, batches, products, pushSubs, staff, stores, type OrderStatus } from "@/db/schema";
import { hashPin, verifyPin, type Session } from "@/core/auth";
import { advanceOrder, confirmCashOrder, confirmQrPayment, refundOrder, rescheduleOrder, type RefundMode } from "@/core/orders";
import { bookCourier, cancelCourier, cancelOrderAndCourier, pretendDriver, returnToStore, tipCourier } from "@/core/delivery";
import type { CourierStatus } from "@/delivery/provider";
import { deliveryConf } from "@/core/courier";
import { listOrders, recordCashCount } from "@/core/reports";
import { editBatch, latestBatch, nextBatchPlan, openBatch, type BatchPlan } from "@/core/batches";
import { runBackup } from "@/core/backup";
import { isOwnImage } from "@/core/uploads";
import { OrderError, type StoreSettings, type Zone } from "@/core/types";
import { loginAllowed, recordLoginFail, staffByPin, type Caller } from "@/core/login";
import { noticeAdded } from "@/core/notify";
import { clientIp } from "@/core/ratelimit";
import { endSession, knownDevice, rememberDevice, requireStaff, startSession, type Role } from "../lib/session";

// ---- sign in ----

export async function login(formData: FormData) {
  const db = await getDb();
  const who: Caller = { ip: clientIp(await headers()), device: await knownDevice() };
  if (!(await loginAllowed(db, who))) redirect("/admin/login?err=locked");
  const me = await staffByPin(db, String(formData.get("pin") ?? ""));
  if (!me) {
    await recordLoginFail(db, who);
    noticeAdded();
    redirect("/admin/login?err=pin");
  }
  await startSession({ staffId: me.id, storeId: me.storeId, role: me.role, name: me.name, v: me.sessionVer });
  await rememberDevice();
  redirect("/admin");
}

export async function logout() {
  await endSession();
  redirect("/admin/login");
}

// ---- helpers ----

function backOf(formData: FormData, fallback: string): string {
  const b = String(formData.get("back") ?? "");
  return /^\/admin(\?[\w=&%.\-]*)?$/.test(b) ? b : fallback;
}
const num = (formData: FormData, k: string) => Number(formData.get(k));
const cents = (formData: FormData, k: string) => Math.round(Number(formData.get(k)) * 100);
const str = (formData: FormData, k: string) => String(formData.get(k) ?? "").trim();

async function run(formData: FormData, roles: Role[], fallback: string, fn: (db: DB, s: Session) => Promise<void>) {
  const session = await requireStaff(roles);
  const back = backOf(formData, fallback);
  const db = await getDb();
  let err = "";
  try {
    await fn(db, session);
  } catch (e) {
    if (!(e instanceof OrderError)) throw e;
    err = e.code;
  }
  redirect(err ? `${back}${back.includes("?") ? "&" : "?"}err=${err}` : back);
}

// ---- orders ----

export async function actConfirm(formData: FormData) {
  await run(formData, ["owner", "staff"], "/admin", (db, s) => confirmCashOrder(db, s.storeId, num(formData, "orderId"), s.staffId));
}

/** The money for a QR order is in the bank account: staff looked. */
export async function actQrConfirm(formData: FormData) {
  await run(formData, ["owner", "staff"], "/admin", (db, s) => confirmQrPayment(db, s.storeId, num(formData, "orderId"), s.staffId));
}

export async function actAdvance(formData: FormData) {
  await run(formData, ["owner", "staff"], "/admin", async (db, s) => {
    const to = str(formData, "to") as OrderStatus;
    const orderId = num(formData, "orderId");
    const [o] = await listOrders(db, s.storeId, { ids: [orderId] });
    if (to === "ready" && o?.status === "out_for_delivery") return returnToStore(db, s.storeId, orderId, s.staffId);
    await advanceOrder(db, s.storeId, orderId, to, s.staffId, { cashCollected: formData.get("cash") === "1" });
  });
}

/** Packed and ready: call a courier for this order. */
export async function actBook(formData: FormData) {
  await run(formData, ["owner", "staff"], "/admin", async (db, s) => {
    await bookCourier(db, s.storeId, num(formData, "orderId"), s.staffId, { serviceType: str(formData, "serviceType").slice(0, 40), early: formData.get("early") === "1" });
  });
}

export async function actCourierCancel(formData: FormData) {
  await run(formData, ["owner", "staff"], "/admin", (db, s) => cancelCourier(db, s.storeId, num(formData, "orderId"), s.staffId));
}

export async function actCourierTip(formData: FormData) {
  await run(formData, ["owner", "staff"], "/admin", (db, s) => tipCourier(db, s.storeId, num(formData, "orderId"), cents(formData, "tip"), s.staffId));
}

/** Try-out only: stand in for the driver, whom the courier's sandbox never sends. */
export async function actPretendDriver(formData: FormData) {
  await run(formData, ["owner", "staff"], "/admin", (db, s) => pretendDriver(db, s.storeId, num(formData, "orderId"), str(formData, "status") as CourierStatus, s.staffId));
}

/** The kitchen finished a whole time slot: every confirmed order in it becomes ready. */
export async function actSlotReady(formData: FormData) {
  await run(formData, ["owner", "staff"], "/admin?tab=prep", async (db, s) => {
    const fulfil = str(formData, "fulfil") === "delivery" ? "delivery" : "pickup";
    const list = await listOrders(db, s.storeId, { fulfilDate: str(formData, "date"), fulfil, slot: str(formData, "slot"), statuses: ["confirmed"] });
    for (const o of list) {
      try {
        await advanceOrder(db, s.storeId, o.id, "ready", s.staffId, {});
      } catch (e) {
        // Someone else moved this one in the meantime; the rest still go through.
        if (!(e instanceof OrderError)) throw e;
      }
    }
  });
}

/** A whole delivery slot is packed: call a courier for every order in it that has none on the way. */
export async function actSlotBook(formData: FormData) {
  await run(formData, ["owner", "staff"], "/admin?tab=prep", async (db, s) => {
    const list = await listOrders(db, s.storeId, { fulfilDate: str(formData, "date"), fulfil: "delivery", slot: str(formData, "slot"), statuses: ["confirmed", "ready"] });
    let failed = 0;
    for (const o of list) {
      if (o.courier && ["assigning", "on_going", "picked_up"].includes(o.courier.status)) continue;
      try {
        await bookCourier(db, s.storeId, o.id, s.staffId, {});
      } catch (e) {
        if (!(e instanceof OrderError)) throw e;
        // No credit or no connection will fail every order the same way; stop and say so.
        if (["courier_no_credit", "courier_unavailable", "not_today"].includes(e.code)) throw e;
        failed++;
      }
    }
    if (failed) throw new OrderError("courier_some_failed");
  });
}

export async function actCancel(formData: FormData) {
  await run(formData, ["owner", "staff"], "/admin", (db, s) =>
    cancelOrderAndCourier(db, s.storeId, num(formData, "orderId"), s.staffId, { noShow: formData.get("noShow") === "1", reason: str(formData, "reason") }));
}

export async function actRefund(formData: FormData) {
  await run(formData, ["owner", "staff"], "/admin", (db, s) =>
    refundOrder(db, s.storeId, num(formData, "orderId"), cents(formData, "amount"), str(formData, "mode") as RefundMode, str(formData, "reason"), s.staffId));
}

/** The customer asked for another day or time. */
export async function actReschedule(formData: FormData) {
  await run(formData, ["owner", "staff"], "/admin", (db, s) =>
    rescheduleOrder(db, s.storeId, num(formData, "orderId"), str(formData, "fulfilDate"), str(formData, "slot"), s.staffId));
}

export async function actCashCount(formData: FormData) {
  await run(formData, ["owner", "staff"], "/admin?tab=cash", async (db, s) => {
    const c = cents(formData, "counted");
    if (!Number.isFinite(c) || c < 0) throw new OrderError("bad_amount");
    await recordCashCount(db, s.storeId, s.staffId, str(formData, "date"), c);
  });
}

// ---- store settings ----

async function patchSettings(db: DB, s: Session, patch: Partial<StoreSettings>, what: string) {
  const [store] = await db.select().from(stores).where(eq(stores.id, s.storeId));
  await db.update(stores).set({ settings: { ...store.settings, ...patch } }).where(eq(stores.id, s.storeId));
  await db.insert(auditLog).values({ storeId: s.storeId, staffId: s.staffId, action: what, detail: patch });
}

export async function actPause(formData: FormData) {
  await run(formData, ["owner", "staff"], "/admin", (db, s) =>
    patchSettings(db, s, { sameDayPaused: formData.get("paused") === "1" }, "sameday_pause"));
}

const HM = /^\d{1,2}:\d{2}$/;
const SLOT = /^\d{1,2}:\d{2}-\d{1,2}:\d{2}$/;
const slots = (v: string) => v.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean);

export async function actSettings(formData: FormData) {
  await run(formData, ["owner"], "/admin?tab=settings", async (db, s) => {
    const pickupSlots = slots(str(formData, "pickupSlots"));
    const deliverySlots = slots(str(formData, "deliverySlots"));
    const zones: Zone[] = str(formData, "zones").split("\n").map((l) => l.split("|").map((x) => x.trim())).filter((p) => p[0])
      .map((p, i) => ({ id: "z" + (i + 1), nameZh: p[0], nameEn: p[1] ?? p[0], postcodes: (p[2] ?? "").split(/[,，\s]+/).filter(Boolean), feeCents: Math.round(Number(p[3]) * 100) }));
    const free = str(formData, "freeDeliveryMin");
    const patch: Partial<StoreSettings> = {
      openTime: str(formData, "openTime"), closeTime: str(formData, "closeTime"),
      sameDayLeadMin: num(formData, "sameDayLeadMin"), pickupSlots, deliverySlots,
      pickupSlotCapacity: num(formData, "pickupSlotCapacity"), deliverySlotCapacity: num(formData, "deliverySlotCapacity"),
      zones, deliveryMinCents: cents(formData, "deliveryMin"), freeDeliveryMinCents: free === "" ? null : Math.round(Number(free) * 100),
      cashDeliveryCapCents: cents(formData, "cashDeliveryCap"), holdMinutes: num(formData, "holdMinutes"),
      noticeZh: str(formData, "noticeZh"), noticeEn: str(formData, "noticeEn"), whatsapp: str(formData, "whatsapp").replace(/\D/g, ""),
    };
    const nums = [patch.sameDayLeadMin, patch.pickupSlotCapacity, patch.deliverySlotCapacity, patch.deliveryMinCents, patch.cashDeliveryCapCents, patch.holdMinutes, patch.freeDeliveryMinCents ?? 0, ...zones.map((z) => z.feeCents)];
    const ok = HM.test(patch.openTime!) && HM.test(patch.closeTime!) && [...pickupSlots, ...deliverySlots].every((x) => SLOT.test(x))
      && pickupSlots.length > 0 && nums.every((n) => Number.isInteger(n) && n! >= 0) && patch.holdMinutes! >= 1
      && zones.every((z) => z.postcodes.length > 0);
    if (!ok) throw new OrderError("bad_settings");
    await patchSettings(db, s, patch, "settings_changed");
  });
}

/** Where the courier collects, how far the store delivers, and how the fee is set. */
export async function actDelivery(formData: FormData) {
  await run(formData, ["owner"], "/admin?tab=settings", async (db, s) => {
    const [store] = await db.select().from(stores).where(eq(stores.id, s.storeId));
    const at = str(formData, "pickupAt").match(/^\(?\s*(-?\d{1,2}(?:\.\d+)?)\s*[,，\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*\)?$/);
    // Left empty: no limit.
    const maxKm = str(formData, "maxKm").trim() === "" ? 0 : num(formData, "maxKm");
    const pricing = str(formData, "pricing") === "zones" ? "zones" : "quote";
    const serviceType = str(formData, "serviceType").toUpperCase().slice(0, 40);
    const phone = str(formData, "pickupPhone").replace(/\D/g, "");
    const address = str(formData, "pickupAddress").slice(0, 300), contact = str(formData, "pickupName").slice(0, 80);
    if (address.length < 8 || !contact) throw new OrderError("bad_pickup");
    if (!at || Math.abs(Number(at[1])) > 90 || Math.abs(Number(at[2])) > 180 || !(maxKm >= 0 && maxKm <= 1000) || !/^[A-Z0-9_]+$/.test(serviceType) || phone.length < 9) throw new OrderError("bad_delivery");
    const lat = Number(at[1]), lng = Number(at[2]);
    const delivery = {
      ...deliveryConf(store.settings), pricing, maxKm, serviceType, thermalBag: formData.get("thermalBag") === "on",
      pickup: { lat, lng, address, name: contact, phone },
    } satisfies StoreSettings["delivery"];
    await patchSettings(db, s, { delivery, mapCenter: { lat, lng }, acceptCash: formData.get("acceptCash") === "on" }, "delivery_changed");
  });
}

// ---- menu and limits ----

const CATEGORIES = ["fish", "shell", "bowl", "box", "limited", "main", "addon"];

export async function actProduct(formData: FormData) {
  await run(formData, ["owner"], "/admin?tab=settings", async (db, s) => {
    const stock = str(formData, "sameDayStock");
    const v = {
      nameZh: str(formData, "nameZh"), nameEn: str(formData, "nameEn"), descZh: str(formData, "descZh"), descEn: str(formData, "descEn"),
      priceCents: cents(formData, "price"), sort: num(formData, "sort") || 0, image: str(formData, "image") || null,
      category: CATEGORIES.includes(str(formData, "category")) ? str(formData, "category") : "main",
      active: formData.get("active") === "on", sellPreorder: formData.get("sellPreorder") === "on", sellSameday: formData.get("sellSameday") === "on",
      sameDayStock: stock === "" ? null : Number(stock),
    };
    if (v.image && !isOwnImage(v.image)) throw new OrderError("bad_image");
    if (!v.nameZh || (Number.isInteger(v.priceCents) && v.priceCents < 0) || (v.sameDayStock != null && (!Number.isInteger(v.sameDayStock) || v.sameDayStock < 0))) throw new OrderError("bad_product");
    const id = num(formData, "productId");
    const [was] = id ? await db.select({ options: products.options }).from(products).where(and(eq(products.id, id), eq(products.storeId, s.storeId))) : [];
    const sizes = parseSizes(str(formData, "sizes"));
    if (!sizes.length && !Number.isInteger(v.priceCents)) throw new OrderError("bad_product");
    Object.assign(v, withSizes(sizes, was?.options ?? [], v.priceCents));
    if (id) await db.update(products).set(v).where(and(eq(products.id, id), eq(products.storeId, s.storeId)));
    else await db.insert(products).values({ ...v, storeId: s.storeId });
    await db.insert(auditLog).values({ storeId: s.storeId, staffId: s.staffId, action: id ? "product_changed" : "product_added", detail: { id, ...v } });
  });
}

/** Today's stock for same-day orders, every dish in one save. Staff adjust it as fish is sold over the counter. */
export async function actStockAll(formData: FormData) {
  await run(formData, ["owner", "staff"], "/admin?tab=settings", async (db, s) => {
    const own = await db.select({ id: products.id, stock: products.sameDayStock }).from(products).where(eq(products.storeId, s.storeId));
    const changes: { productId: number; stock: number | null }[] = [];
    for (const p of own) {
      const raw = formData.get(`stock_${p.id}`);
      if (raw == null) continue;
      const v = String(raw).trim() === "" ? null : Number(raw);
      if (v != null && (!Number.isInteger(v) || v < 0)) throw new OrderError("bad_product");
      if (v !== p.stock) changes.push({ productId: p.id, stock: v });
    }
    for (const c of changes) await db.update(products).set({ sameDayStock: c.stock }).where(and(eq(products.id, c.productId), eq(products.storeId, s.storeId)));
    if (changes.length) await db.insert(auditLog).values({ storeId: s.storeId, staffId: s.staffId, action: "stock_set", detail: { changes } });
  });
}

async function ownBatch(db: DB, s: Session, batchId: number) {
  const [b] = await db.select().from(batches).where(and(eq(batches.id, batchId), eq(batches.storeId, s.storeId)));
  if (!b) throw new OrderError("no_batch");
  return b;
}

/** Pre-order limits for one arrival, every dish in one save. */
export async function actQuotaAll(formData: FormData) {
  await run(formData, ["owner"], "/admin?tab=settings", async (db, s) => {
    const b = await ownBatch(db, s, num(formData, "batchId"));
    const own = await db.select({ id: products.id }).from(products).where(eq(products.storeId, s.storeId));
    const rows: { batchId: number; productId: number; quota: number }[] = [];
    for (const p of own) {
      const raw = formData.get(`quota_${p.id}`);
      if (raw == null || String(raw).trim() === "") continue;
      const quota = Number(raw);
      if (!Number.isInteger(quota) || quota < 0) throw new OrderError("bad_product");
      rows.push({ batchId: b.id, productId: p.id, quota });
    }
    for (const r of rows) {
      await db.insert(batchItems).values(r).onConflictDoUpdate({ target: [batchItems.batchId, batchItems.productId], set: { quota: r.quota } });
    }
    await db.insert(auditLog).values({ storeId: s.storeId, staffId: s.staffId, action: "quota_set", detail: { batchId: b.id, rows: rows.map((r) => [r.productId, r.quota]) } });
  });
}

export async function actBatchClose(formData: FormData) {
  await run(formData, ["owner"], "/admin?tab=settings", async (db, s) => {
    const b = await ownBatch(db, s, num(formData, "batchId"));
    await db.update(batches).set({ status: "closed" }).where(eq(batches.id, b.id));
    await db.insert(auditLog).values({ storeId: s.storeId, staffId: s.staffId, action: "batch_closed", detail: { batchId: b.id } });
  });
}

const planOf = (formData: FormData): BatchPlan => ({
  nameZh: str(formData, "nameZh"), nameEn: str(formData, "nameEn"), arriveDate: str(formData, "arriveDate"),
  cutoffLocal: str(formData, "cutoff"), fulfilDates: formData.getAll("fulfilDate").map((d) => String(d)),
});
const tz = async (db: DB, s: Session) => (await db.select().from(stores).where(eq(stores.id, s.storeId)))[0].settings.timezone;

/** Open a new arrival for pre-order. Limits start as a copy of the previous arrival's. */
export async function actBatchNew(formData: FormData) {
  await run(formData, ["owner"], "/admin?tab=settings", async (db, s) => {
    await openBatch(db, s.storeId, await tz(db, s), planOf(formData), s.staffId);
  });
}

/** One tap: the same arrival again, as many weeks later as it takes to lie ahead. */
export async function actBatchRepeat(formData: FormData) {
  await run(formData, ["owner"], "/admin?tab=settings", async (db, s) => {
    const prev = await latestBatch(db, s.storeId);
    if (!prev) throw new OrderError("no_batch");
    const zone = await tz(db, s);
    await openBatch(db, s.storeId, zone, nextBatchPlan(prev, zone), s.staffId);
  });
}

/** Fix an open arrival: its name, cut-off or days. */
export async function actBatchEdit(formData: FormData) {
  await run(formData, ["owner"], "/admin?tab=settings", async (db, s) => {
    await editBatch(db, s.storeId, await tz(db, s), num(formData, "batchId"), planOf(formData), s.staffId);
  });
}

// ---- people ----

const PIN = /^\d{6,8}$/;
async function pinFree(db: DB, pin: string, exceptId = 0) {
  // Sign-in is by PIN alone, so no two people anywhere on this site can share one.
  const all = await db.select().from(staff).where(eq(staff.active, true));
  if (all.some((x) => x.id !== exceptId && verifyPin(pin, x.pinHash))) throw new OrderError("pin_taken");
}

/** The owner sets a new sign-in PIN for themselves or another staff member. Sign-ins made with the old one stop working. */
export async function actPin(formData: FormData) {
  await run(formData, ["owner"], "/admin?tab=settings", async (db, s) => {
    const pin = str(formData, "pin");
    if (!PIN.test(pin)) throw new OrderError("bad_pin");
    const [target] = await db.select().from(staff).where(and(eq(staff.id, num(formData, "staffId")), eq(staff.storeId, s.storeId), eq(staff.active, true)));
    if (!target) throw new OrderError("bad_pin");
    await pinFree(db, pin, target.id);
    const ver = target.sessionVer + 1;
    await db.update(staff).set({ pinHash: hashPin(pin), sessionVer: ver }).where(eq(staff.id, target.id));
    await db.insert(auditLog).values({ storeId: s.storeId, staffId: s.staffId, action: "pin_changed", detail: { staffId: target.id } });
    // Changing one's own PIN must not sign this device out.
    if (target.id === s.staffId) await startSession({ staffId: s.staffId, storeId: s.storeId, role: s.role, name: s.name, v: ver });
  });
}

export async function actStaffAdd(formData: FormData) {
  await run(formData, ["owner"], "/admin?tab=settings", async (db, s) => {
    const name = str(formData, "name").slice(0, 30);
    const pin = str(formData, "pin");
    const role = str(formData, "role") === "owner" ? "owner" : "staff";
    if (!name) throw new OrderError("bad_staff");
    if (!PIN.test(pin)) throw new OrderError("bad_pin");
    await pinFree(db, pin);
    const [same] = await db.select().from(staff).where(and(eq(staff.storeId, s.storeId), eq(staff.name, name)));
    if (same?.active) throw new OrderError("staff_name_taken");
    // Someone who left and came back gets the old record again, so past orders keep one name.
    const [row] = same
      ? await db.update(staff).set({ active: true, role, pinHash: hashPin(pin), sessionVer: same.sessionVer + 1 }).where(eq(staff.id, same.id)).returning()
      : await db.insert(staff).values({ storeId: s.storeId, name, role, pinHash: hashPin(pin) }).returning();
    await db.insert(auditLog).values({ storeId: s.storeId, staffId: s.staffId, action: "staff_added", detail: { staffId: row.id, name, role } });
  });
}

/** Someone left: their PIN stops working at once, on every device, and their phones stop getting notifications. */
export async function actStaffRemove(formData: FormData) {
  await run(formData, ["owner"], "/admin?tab=settings", async (db, s) => {
    const id = num(formData, "staffId");
    if (id === s.staffId) throw new OrderError("staff_self");
    const [target] = await db.select().from(staff).where(and(eq(staff.id, id), eq(staff.storeId, s.storeId), eq(staff.active, true)));
    if (!target) throw new OrderError("bad_staff");
    await db.update(staff).set({ active: false, sessionVer: target.sessionVer + 1 }).where(eq(staff.id, id));
    await db.delete(pushSubs).where(eq(pushSubs.staffId, id));
    await db.insert(auditLog).values({ storeId: s.storeId, staffId: s.staffId, action: "staff_removed", detail: { staffId: id, name: target.name } });
  });
}

// ---- the shop itself ----

export async function actStoreProfile(formData: FormData) {
  await run(formData, ["owner"], "/admin?tab=settings", async (db, s) => {
    const nameZh = str(formData, "nameZh").slice(0, 40), nameEn = str(formData, "nameEn").slice(0, 60);
    if (!nameZh) throw new OrderError("bad_settings");
    const heroImage = str(formData, "heroImage");
    const gallery = [...new Set(formData.getAll("gallery").map((g) => String(g).trim()).filter(Boolean))].slice(0, 8);
    if (![heroImage, ...gallery].filter(Boolean).every(isOwnImage)) throw new OrderError("bad_image");
    const [store] = await db.select().from(stores).where(eq(stores.id, s.storeId));
    await db.update(stores).set({ nameZh, nameEn: nameEn || nameZh, settings: { ...store.settings, heroImage: heroImage || undefined, gallery } }).where(eq(stores.id, s.storeId));
    await db.insert(auditLog).values({ storeId: s.storeId, staffId: s.staffId, action: "store_profile", detail: { nameZh, nameEn, heroImage, gallery } });
  });
}

/** The store's own payment QR: the picture customers scan, and whose name their app will show. */
export async function actPayQr(formData: FormData) {
  await run(formData, ["owner"], "/admin?tab=settings", async (db, s) => {
    const image = str(formData, "qrImage"), payee = str(formData, "qrPayee").trim().slice(0, 60);
    const on = formData.get("qrOn") === "on";
    if (image && !isOwnImage(image)) throw new OrderError("bad_image");
    if (on && (!image || !payee)) throw new OrderError("bad_payqr");
    await patchSettings(db, s, { payQr: { on, image, payee } }, "payqr_changed");
  });
}

/** Take a copy of the data right now, for example before a big change to the menu. */
export async function actBackupNow(formData: FormData) {
  await run(formData, ["owner"], "/admin?tab=settings", async (db, s) => {
    try {
      if (!(await runBackup(db, await tz(db, s)))) throw new OrderError("backup_failed");
    } catch (e) {
      if (e instanceof OrderError) throw e;
      console.error("backup failed", e);
      throw new OrderError("backup_failed");
    }
  });
}
