"use server";
import { redirect } from "next/navigation";
import { and, desc, eq } from "drizzle-orm";
import { getDb, type DB } from "@/db/client";
import { auditLog, batchItems, batches, products, staff, stores, type OrderStatus } from "@/db/schema";
import { hashPin, verifyPin, type Session } from "@/core/auth";
import { advanceOrder, cancelOrder, confirmCashOrder, refundOrder, type RefundMode } from "@/core/orders";
import { listOrders, recordCashCount } from "@/core/reports";
import { zonedToUtc } from "@/core/time";
import { OrderError, type StoreSettings, type Zone } from "@/core/types";
import { endSession, requireStaff, startSession, type Role } from "../lib/session";

// ---- sign in ----

const fails: number[] = [];

export async function login(formData: FormData) {
  const now = Date.now();
  while (fails.length && fails[0] < now - 10 * 60_000) fails.shift();
  if (fails.length >= 8) redirect("/admin/login?err=locked");
  const pin = String(formData.get("pin") ?? "");
  const db = await getDb();
  const all = await db.select().from(staff).where(eq(staff.active, true));
  const who = /^\d{4,8}$/.test(pin) ? all.find((s) => verifyPin(pin, s.pinHash)) : undefined;
  if (!who) {
    fails.push(now);
    redirect("/admin/login?err=pin");
  }
  await startSession({ staffId: who.id, storeId: who.storeId, role: who.role, name: who.name });
  redirect(who.role === "driver" ? "/driver" : "/admin");
}

export async function logout() {
  await endSession();
  redirect("/admin/login");
}

// ---- helpers ----

function backOf(formData: FormData, fallback: string): string {
  const b = String(formData.get("back") ?? "");
  return /^\/(admin|driver)(\?[\w=&%.\-]*)?$/.test(b) ? b : fallback;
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

export async function actAdvance(formData: FormData) {
  await run(formData, ["owner", "staff", "driver"], "/admin", async (db, s) => {
    const to = str(formData, "to") as OrderStatus;
    // Drivers only handle the delivery leg.
    if (s.role === "driver" && !["out_for_delivery", "completed", "ready"].includes(to)) throw new OrderError("bad_status");
    await advanceOrder(db, s.storeId, num(formData, "orderId"), to, s.staffId, { cashCollected: formData.get("cash") === "1", deliveryOnly: s.role === "driver" });
  });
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

export async function actCancel(formData: FormData) {
  await run(formData, ["owner", "staff"], "/admin", (db, s) =>
    cancelOrder(db, s.storeId, num(formData, "orderId"), s.staffId, { noShow: formData.get("noShow") === "1", reason: str(formData, "reason") }));
}

export async function actRefund(formData: FormData) {
  await run(formData, ["owner", "staff"], "/admin", (db, s) =>
    refundOrder(db, s.storeId, num(formData, "orderId"), cents(formData, "amount"), str(formData, "mode") as RefundMode, str(formData, "reason"), s.staffId));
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

// ---- menu and limits ----

const CATEGORIES = ["bowl", "box", "limited", "main", "addon"];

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
    if (!v.nameZh || !Number.isInteger(v.priceCents) || v.priceCents < 0 || (v.sameDayStock != null && (!Number.isInteger(v.sameDayStock) || v.sameDayStock < 0))) throw new OrderError("bad_product");
    const id = num(formData, "productId");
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

/** Open a new arrival for pre-order. Limits start as a copy of the previous arrival's. */
export async function actBatchNew(formData: FormData) {
  await run(formData, ["owner"], "/admin?tab=settings", async (db, s) => {
    const [store] = await db.select().from(stores).where(eq(stores.id, s.storeId));
    const arriveDate = str(formData, "arriveDate");
    const cutoff = str(formData, "cutoff");
    const D = /^\d{4}-\d{2}-\d{2}$/;
    const fulfilDates = [...new Set(formData.getAll("fulfilDate").map((d) => String(d).trim()).filter(Boolean))].sort();
    if (!D.test(arriveDate) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(cutoff) || !fulfilDates.length || !fulfilDates.every((d) => D.test(d))) throw new OrderError("bad_batch");
    const [prev] = await db.select().from(batches).where(eq(batches.storeId, s.storeId)).orderBy(desc(batches.id)).limit(1);
    const [b] = await db.insert(batches).values({
      storeId: s.storeId, nameZh: str(formData, "nameZh") || "到货", nameEn: str(formData, "nameEn") || "Arrival",
      arriveDate, cutoffAt: zonedToUtc(cutoff, store.settings.timezone), fulfilDates,
    }).returning();
    if (prev) {
      const items = await db.select().from(batchItems).where(eq(batchItems.batchId, prev.id));
      if (items.length) await db.insert(batchItems).values(items.map((i) => ({ batchId: b.id, productId: i.productId, quota: i.quota })));
    }
    await db.insert(auditLog).values({ storeId: s.storeId, staffId: s.staffId, action: "batch_opened", detail: { batchId: b.id } });
  });
}

/** The owner sets a new sign-in PIN for themselves or another staff member. */
export async function actPin(formData: FormData) {
  await run(formData, ["owner"], "/admin?tab=settings", async (db, s) => {
    const pin = str(formData, "pin");
    if (!/^\d{6,8}$/.test(pin)) throw new OrderError("bad_pin");
    const all = await db.select().from(staff).where(eq(staff.storeId, s.storeId));
    const target = all.find((x) => x.id === num(formData, "staffId"));
    if (!target) throw new OrderError("bad_pin");
    // Sign-in is by PIN alone, so two people cannot share one.
    if (all.some((x) => x.id !== target.id && verifyPin(pin, x.pinHash))) throw new OrderError("pin_taken");
    await db.update(staff).set({ pinHash: hashPin(pin) }).where(eq(staff.id, target.id));
    await db.insert(auditLog).values({ storeId: s.storeId, staffId: s.staffId, action: "pin_changed", detail: { staffId: target.id } });
  });
}
