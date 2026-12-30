import crypto from "node:crypto";
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { DB } from "@/db/client";
import {
  auditLog, batchItems, batches, customers, orderItems, orders, paymentEvents, payments, products, stores,
  type OrderStatus,
} from "@/db/schema";
import { getProvider } from "@/payments";
import type { PaymentEvent } from "@/payments/provider";
import { normalizePhone } from "./money";
import { customerFee, deliveryConf, quoteDelivery } from "./courier";
import { noticeAdded, notifyOrder } from "./notify";
import { hm, localParts, slotEnd, slotStart } from "./time";
import type { CourierProvider } from "@/delivery/provider";
import { OrderError, type ChosenOption, type Lang, type StoreSettings, type Zone } from "./types";

export type Store = typeof stores.$inferSelect;
export type Order = typeof orders.$inferSelect;
export type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];

export interface CartLine {
  productId: number;
  qty: number;
  options?: { groupId: string; choiceId: string }[];
}

export interface PlaceOrderInput {
  channel: "preorder" | "sameday";
  batchId?: number;
  fulfil: "pickup" | "delivery";
  fulfilDate: string;
  slot: string;
  items: CartLine[];
  name: string;
  phone: string;
  address?: string;
  postcode?: string;
  addressDetail?: string;
  /** The customer's map pin, when the address was picked on a map. */
  lat?: number | null;
  lng?: number | null;
  placeId?: string | null;
  /** The delivery fee the customer was shown; an order is refused rather than charged a different one. */
  shownFeeCents?: number;
  note?: string;
  payMethod: "online" | "cash" | "qr";
  lang?: Lang;
}

/** Statuses that occupy a time slot. */
export const SLOT_STATUSES: OrderStatus[] = ["pending_payment", "pending_confirm", "confirmed", "ready", "out_for_delivery", "completed"];

export function zoneFor(settings: StoreSettings, postcode: string): Zone | undefined {
  const pc = postcode.trim();
  return settings.zones.find((z) =>
    z.postcodes.some((p) => (p.endsWith("*") ? pc.startsWith(p.slice(0, -1)) : p === pc)),
  );
}

export function deliveryFee(settings: StoreSettings, zone: Zone, subtotalCents: number): number {
  if (settings.freeDeliveryMinCents != null && subtotalCents >= settings.freeDeliveryMinCents) return 0;
  return zone.feeCents;
}

interface PricedLine {
  productId: number; nameZh: string; nameEn: string; unitCents: number; qty: number; options: ChosenOption[];
}

/**
 * Price a cart from the catalogue. Prices sent by the browser are never used.
 */
async function priceCart(db: DB | Tx, store: Store, input: PlaceOrderInput): Promise<PricedLine[]> {
  if (!input.items.length) throw new OrderError("empty_cart");
  const ids = [...new Set(input.items.map((i) => i.productId))];
  const rows = await db.select().from(products).where(and(eq(products.storeId, store.id), inArray(products.id, ids)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return input.items.map((line) => {
    const p = byId.get(line.productId);
    if (!Number.isInteger(line.qty) || line.qty < 1 || line.qty > 50) throw new OrderError("bad_qty");
    const sells = p && p.active && (input.channel === "preorder" ? p.sellPreorder : p.sellSameday);
    if (!p || !sells) throw new OrderError("not_available", { productId: line.productId });
    const chosen: ChosenOption[] = [];
    for (const g of p.options) {
      const picks = (line.options ?? []).filter((o) => o.groupId === g.id);
      if (g.required && picks.length === 0) throw new OrderError("option_required", { productId: p.id, groupId: g.id });
      if (!g.multi && picks.length > 1) throw new OrderError("option_single", { productId: p.id, groupId: g.id });
      for (const pick of picks) {
        const c = g.choices.find((x) => x.id === pick.choiceId);
        if (!c) throw new OrderError("option_unknown", { productId: p.id });
        chosen.push({ groupId: g.id, choiceId: c.id, nameZh: c.nameZh, nameEn: c.nameEn, priceCents: c.priceCents });
      }
    }
    const unitCents = p.priceCents + chosen.reduce((s, c) => s + c.priceCents, 0);
    return { productId: p.id, nameZh: p.nameZh, nameEn: p.nameEn, unitCents, qty: line.qty, options: chosen };
  });
}

function qtyByProduct(lines: { productId: number; qty: number }[]): Map<number, number> {
  const m = new Map<number, number>();
  for (const l of lines) m.set(l.productId, (m.get(l.productId) ?? 0) + l.qty);
  return m;
}

/**
 * Take stock for an order. Each update only succeeds while enough is left,
 * so two customers can never both get the last portion. Runs inside a
 * transaction: if any product is short, nothing is taken.
 */
async function reserveStock(tx: Tx, order: Pick<Order, "id" | "channel" | "batchId">, lines: { productId: number; qty: number }[]) {
  for (const [productId, qty] of qtyByProduct(lines)) {
    if (order.channel === "preorder") {
      const ok = await tx.update(batchItems)
        .set({ reserved: sql`${batchItems.reserved} + ${qty}` })
        .where(and(
          eq(batchItems.batchId, order.batchId!), eq(batchItems.productId, productId),
          sql`${batchItems.reserved} + ${qty} <= ${batchItems.quota}`,
        )).returning({ id: batchItems.id });
      if (!ok.length) throw new OrderError("sold_out", { productId });
    } else {
      const [p] = await tx.select({ stock: products.sameDayStock }).from(products).where(eq(products.id, productId));
      if (p.stock == null) continue; // not tracked
      const ok = await tx.update(products)
        .set({ sameDayStock: sql`${products.sameDayStock} - ${qty}` })
        .where(and(eq(products.id, productId), gte(products.sameDayStock, qty)))
        .returning({ id: products.id });
      if (!ok.length) throw new OrderError("sold_out", { productId });
    }
  }
  await tx.update(orders).set({ stockHeld: true }).where(eq(orders.id, order.id));
}

async function releaseStock(tx: Tx, order: Order) {
  if (!order.stockHeld) return;
  const lines = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
  for (const [productId, qty] of qtyByProduct(lines)) {
    if (order.channel === "preorder") {
      await tx.update(batchItems).set({ reserved: sql`greatest(${batchItems.reserved} - ${qty}, 0)` })
        .where(and(eq(batchItems.batchId, order.batchId!), eq(batchItems.productId, productId)));
    } else {
      await tx.update(products).set({ sameDayStock: sql`${products.sameDayStock} + ${qty}` })
        .where(and(eq(products.id, productId), sql`${products.sameDayStock} is not null`));
    }
  }
  await tx.update(orders).set({ stockHeld: false }).where(eq(orders.id, order.id));
}

export async function audit(tx: DB | Tx, storeId: number, action: string, orderId: number | null, staffId: number | null, detail: Record<string, unknown> = {}) {
  await tx.insert(auditLog).values({ storeId, action, orderId, staffId, detail });
}

export async function setStatus(tx: Tx, orderId: number, status: OrderStatus, extra: Partial<Order> = {}) {
  await tx.update(orders).set({ status, updatedAt: new Date(), ...extra }).where(eq(orders.id, orderId));
}

/** Check channel rules (cut-off, opening hours, lead time, slot) before an order is created. */
async function checkRules(tx: Tx, store: Store, input: PlaceOrderInput, now: Date) {
  const s = store.settings;
  const local = localParts(now, s.timezone);
  const slots = input.fulfil === "pickup" ? s.pickupSlots : s.deliverySlots;
  if (!slots.includes(input.slot)) throw new OrderError("bad_slot");

  if (input.channel === "preorder") {
    const [b] = await tx.select().from(batches).where(and(eq(batches.id, input.batchId ?? -1), eq(batches.storeId, store.id)));
    if (!b || b.status !== "open") throw new OrderError("batch_closed");
    if (now >= b.cutoffAt) throw new OrderError("past_cutoff");
    if (!b.fulfilDates.includes(input.fulfilDate)) throw new OrderError("bad_date");
  } else {
    if (s.sameDayPaused) throw new OrderError("paused");
    if (input.fulfilDate !== local.date) throw new OrderError("bad_date");
    if (local.minutes < hm(s.openTime) || local.minutes >= hm(s.closeTime)) throw new OrderError("closed");
    if (slotStart(input.slot) < local.minutes + s.sameDayLeadMin) throw new OrderError("slot_too_soon");
  }

  const capacity = input.fulfil === "pickup" ? s.pickupSlotCapacity : s.deliverySlotCapacity;
  const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(orders).where(and(
    eq(orders.storeId, store.id), eq(orders.fulfilDate, input.fulfilDate),
    eq(orders.fulfil, input.fulfil), eq(orders.slot, input.slot), inArray(orders.status, SLOT_STATUSES),
  ));
  if (n >= capacity) throw new OrderError("slot_full");
}

async function nextCode(tx: Tx, storeId: number): Promise<string> {
  const [{ n }] = await tx.update(stores).set({ orderSeq: sql`${stores.orderSeq} + 1` })
    .where(eq(stores.id, storeId)).returning({ n: stores.orderSeq });
  return "K" + String(n).padStart(4, "0");
}

export interface PlacedOrder { order: Order; payUrl: string | null }

/**
 * Create an order.
 * - Online payment: stock is held for settings.holdMinutes and the customer is
 *   sent to the provider's payment page. The order becomes confirmed only when
 *   the provider notifies the server (see handlePaymentEvent).
 * - Cash: the order waits for staff; it takes stock only when staff confirm it.
 */
/** Orders one phone number may have waiting for payment at once, and how many the whole shop may. */
export const MAX_UNPAID_PER_PHONE = 3;
export const MAX_UNPAID_PER_STORE = 60;

/** A customer paying by QR gets at least this long before the held stock is released. */
export const QR_HOLD_MIN = 30;
export const qrOn = (s: { payQr?: { on: boolean; image: string } }) => !!s.payQr?.on && !!s.payQr.image;

export async function placeOrder(db: DB, storeSlug: string, input: PlaceOrderInput, now = new Date(), courier?: CourierProvider): Promise<PlacedOrder> {
  await expireHolds(db, now);
  const [store] = await db.select().from(stores).where(eq(stores.slug, storeSlug));
  if (!store) throw new OrderError("no_store");
  const s = store.settings;
  const name = input.name.trim();
  const phone = normalizePhone(input.phone);
  if (!name) throw new OrderError("name_required");
  if (phone.length < 9 || phone.length > 15) throw new OrderError("phone_invalid");
  if (input.payMethod === "cash" && !s.acceptCash) throw new OrderError("cash_off");
  // The store's QR, when on, is how orders are paid: the payment page is not offered beside it.
  if ((input.payMethod === "qr") !== qrOn(s) && input.payMethod !== "cash") throw new OrderError("pay_method_off");

  // Unpaid orders hold stock for a while. Neither one phone number nor a flood of made-up ones may tie up the shelf.
  const holding = await db.select({ phone: orders.customerPhone }).from(orders).where(and(eq(orders.storeId, store.id), eq(orders.status, "pending_payment")));
  if (holding.filter((h) => h.phone === phone).length >= MAX_UNPAID_PER_PHONE) throw new OrderError("too_many_unpaid");
  if (holding.length >= MAX_UNPAID_PER_STORE) throw new OrderError("busy");

  // A courier delivery is priced by the courier for this address, before anything is written.
  const byQuote = input.fulfil === "delivery" && deliveryConf(s).pricing === "quote";
  let quoted: { feeCents: number; distanceM: number } | null = null;
  if (byQuote) {
    if (!input.address?.trim()) throw new OrderError("address_required");
    if (!Number.isFinite(input.lat) || !Number.isFinite(input.lng)) throw new OrderError("pin_required");
    quoted = await quoteDelivery(s, { lat: input.lat!, lng: input.lng!, address: input.address.trim() }, { lang: input.lang }, courier);
  }

  const order = await db.transaction(async (tx) => {
    await checkRules(tx, store, input, now);
    const lines = await priceCart(tx, store, input);
    const subtotalCents = lines.reduce((sum, l) => sum + l.unitCents * l.qty, 0);

    let zone: Zone | undefined;
    let deliveryFeeCents = 0;
    if (input.fulfil === "delivery") {
      if (!input.address?.trim()) throw new OrderError("address_required");
      if (subtotalCents < s.deliveryMinCents) throw new OrderError("below_delivery_min", { minCents: s.deliveryMinCents });
      if (quoted) {
        deliveryFeeCents = customerFee(s, quoted.feeCents, subtotalCents);
        if (input.shownFeeCents != null && input.shownFeeCents !== deliveryFeeCents) throw new OrderError("fee_changed", { feeCents: deliveryFeeCents });
      } else {
        zone = zoneFor(s, input.postcode ?? "");
        if (!zone) throw new OrderError("no_zone");
        deliveryFeeCents = deliveryFee(s, zone, subtotalCents);
      }
    }
    const totalCents = subtotalCents + deliveryFeeCents;
    if (input.payMethod === "cash" && input.fulfil === "delivery" && totalCents > s.cashDeliveryCapCents) {
      throw new OrderError("cash_cap", { capCents: s.cashDeliveryCapCents });
    }

    const [customer] = await tx.insert(customers).values({ storeId: store.id, phone, name })
      .onConflictDoUpdate({ target: [customers.storeId, customers.phone], set: { name } }).returning();

    const byQr = input.payMethod === "qr";
    // Both wait for money with the stock held; a QR payer needs longer, to open the banking app and type the amount.
    const online = input.payMethod === "online" || byQr;
    const holdMin = byQr ? Math.max(s.holdMinutes, QR_HOLD_MIN) : s.holdMinutes;
    const delivery = input.fulfil === "delivery";
    const pinned = delivery && Number.isFinite(input.lat) && Number.isFinite(input.lng);
    const [created] = await tx.insert(orders).values({
      storeId: store.id, code: await nextCode(tx, store.id), token: crypto.randomBytes(16).toString("hex"),
      channel: input.channel, batchId: input.channel === "preorder" ? input.batchId! : null,
      fulfil: input.fulfil, fulfilDate: input.fulfilDate, slot: input.slot,
      payTiming: "prepay", payMethod: input.payMethod,
      customerId: customer.id, customerName: name, customerPhone: phone,
      address: input.address?.trim() ?? "", postcode: input.postcode?.trim() ?? "", zoneId: zone?.id ?? null,
      addressDetail: delivery ? (input.addressDetail ?? "").trim().slice(0, 200) : "",
      lat: pinned ? input.lat! : null, lng: pinned ? input.lng! : null, placeId: pinned ? input.placeId?.slice(0, 300) || null : null,
      note: (input.note ?? "").trim().slice(0, 500), lang: input.lang ?? "zh",
      subtotalCents, deliveryFeeCents, totalCents,
      status: online ? "pending_payment" : "pending_confirm",
      holdExpiresAt: online ? new Date(now.getTime() + holdMin * 60_000) : null,
      deliveryMethod: input.fulfil === "delivery" ? "lalamove" : null, distanceM: quoted?.distanceM ?? null,
    }).returning();
    await tx.insert(orderItems).values(lines.map((l) => ({ orderId: created.id, ...l })));
    if (online) await reserveStock(tx, created, lines);
    // A cash order waits for staff, so staff are told now. A paid order is announced when the money arrives.
    else await notifyOrder(tx, created, "cash_pending");
    await audit(tx, store.id, "order_placed", created.id, null, { payMethod: input.payMethod, channel: input.channel });
    return { ...created, stockHeld: online };
  });

  // Paid by QR: the order page shows the code; nothing to tell staff until the customer says they paid.
  if (order.payMethod === "qr") return { order, payUrl: null };
  if (order.payMethod !== "online") {
    noticeAdded();
    return { order, payUrl: null };
  }
  try {
    return { order, payUrl: await openCharge(db, storeSlug, order) };
  } catch (e) {
    // The provider could not open a bill: give the stock back instead of leaving a dead hold.
    await db.transaction(async (tx) => {
      await releaseStock(tx, order);
      await setStatus(tx, order.id, "cancelled");
      await audit(tx, order.storeId, "charge_failed", order.id, null, { error: String(e) });
    });
    throw new OrderError("payment_unavailable");
  }
}

async function openCharge(db: DB, storeSlug: string, order: Order): Promise<string> {
  const provider = getProvider();
  const charge = await provider.createCharge({
    orderCode: order.code, amountCents: order.totalCents,
    customerName: order.customerName, customerPhone: order.customerPhone,
    returnUrl: `/${storeSlug}/o/${order.token}`,
  });
  await db.insert(payments).values({
    storeId: order.storeId, orderId: order.id, kind: "charge", method: "online",
    provider: provider.name, providerRef: charge.ref, payUrl: charge.payUrl, amountCents: order.totalCents, status: "pending",
  });
  return charge.payUrl;
}

/**
 * Give the customer a fresh payment page when the first attempt failed and
 * the hold is still running. An attempt that is still open is reused.
 */
export async function retryPayment(db: DB, storeSlug: string, token: string, now = new Date()): Promise<string> {
  await expireHolds(db, now);
  const [row] = await db.select({ order: orders }).from(orders).innerJoin(stores, eq(stores.id, orders.storeId))
    .where(and(eq(stores.slug, storeSlug), eq(orders.token, token)));
  if (!row || row.order.status !== "pending_payment" || row.order.payMethod === "qr") throw new OrderError("bad_status");
  const [open] = await db.select().from(payments)
    .where(and(eq(payments.orderId, row.order.id), eq(payments.kind, "charge"), eq(payments.status, "pending")));
  if (open?.payUrl) return open.payUrl;
  try {
    return await openCharge(db, storeSlug, row.order);
  } catch {
    throw new OrderError("payment_unavailable");
  }
}

/**
 * The customer says they have paid by QR. Nothing is confirmed yet: the order
 * stops counting down, and staff are told to look for the money.
 */
export async function claimQrPaid(db: DB, storeSlug: string, token: string, now = new Date(), receipt?: string): Promise<{ replaced: string | null }> {
  await expireHolds(db, now);
  let replaced: string | null = null;
  const told = await db.transaction(async (tx) => {
    const [row] = await tx.select({ order: orders }).from(orders).innerJoin(stores, eq(stores.id, orders.storeId))
      .where(and(eq(stores.slug, storeSlug), eq(orders.token, token))).for("update");
    const o = row?.order;
    if (!o || o.payMethod !== "qr" || o.status !== "pending_payment") throw new OrderError("bad_status");
    const [claim] = await tx.select().from(payments).where(and(eq(payments.orderId, o.id), eq(payments.method, "qr"), eq(payments.status, "pending")));
    if (claim) {
      // Said again, or a screenshot added or swapped for a better one: staff already know about the order.
      if (receipt) {
        replaced = claim.receipt;
        await tx.update(payments).set({ receipt }).where(eq(payments.id, claim.id));
        await audit(tx, o.storeId, "qr_receipt", o.id, null);
      }
      return false;
    }
    await tx.insert(payments).values({ storeId: o.storeId, orderId: o.id, kind: "charge", method: "qr", amountCents: o.totalCents, status: "pending", receipt: receipt ?? null });
    await tx.update(orders).set({ holdExpiresAt: null, updatedAt: new Date() }).where(eq(orders.id, o.id));
    await audit(tx, o.storeId, "qr_claimed", o.id, null);
    await notifyOrder(tx, o, "qr_claimed");
    return true;
  });
  if (told) noticeAdded();
  return { replaced };
}

/**
 * Staff have seen the money in the store's bank account. This is the only
 * thing that makes a QR order real. An order that ran out of time while the
 * customer was paying is taken back in, if what it ordered is still there.
 */
export async function confirmQrPayment(db: DB, storeId: number, orderId: number, staffId: number) {
  await db.transaction(async (tx) => {
    const o = await loadForStaff(tx, storeId, orderId);
    if (o.payMethod !== "qr" || !["pending_payment", "expired"].includes(o.status)) throw new OrderError("bad_status");
    if (o.status === "expired") {
      const lines = await tx.select().from(orderItems).where(eq(orderItems.orderId, o.id));
      await reserveStock(tx, o, lines);
    }
    const settled = { status: "succeeded" as const, staffId, settledAt: new Date() };
    const [claim] = await tx.select().from(payments).where(and(eq(payments.orderId, o.id), eq(payments.method, "qr"), eq(payments.kind, "charge"), eq(payments.status, "pending")));
    if (claim) await tx.update(payments).set({ ...settled, amountCents: o.totalCents }).where(eq(payments.id, claim.id));
    else await tx.insert(payments).values({ storeId, orderId: o.id, kind: "charge", method: "qr", amountCents: o.totalCents, ...settled });
    await setStatus(tx, o.id, "confirmed", { holdExpiresAt: null });
    await audit(tx, storeId, "qr_confirmed", o.id, staffId, { amountCents: o.totalCents, claimed: !!claim });
  });
}

/** Release stock of online orders that were not paid in time. Safe to call often. */
export async function expireHolds(db: DB, now = new Date()): Promise<number> {
  const stale = await db.select().from(orders)
    .where(and(eq(orders.status, "pending_payment"), lt(orders.holdExpiresAt, now)));
  for (const o of stale) {
    await db.transaction(async (tx) => {
      const [fresh] = await tx.select().from(orders).where(eq(orders.id, o.id)).for("update");
      if (fresh.status !== "pending_payment") return;
      await releaseStock(tx, fresh);
      await setStatus(tx, fresh.id, "expired");
      await tx.update(payments).set({ status: "expired" })
        .where(and(eq(payments.orderId, fresh.id), eq(payments.status, "pending")));
      await audit(tx, fresh.storeId, "hold_expired", fresh.id, null);
    });
  }
  return stale.length;
}

export type EventResult = "applied" | "duplicate" | "unknown_ref" | "amount_mismatch" | "failed_recorded" | "refund_due";

/**
 * Apply a verified provider notification. This is the only place an online
 * payment turns an order into "paid".
 * - The same event twice is applied once.
 * - The amount must equal what we billed.
 * - If the hold had already expired, stock is taken again; if it is gone, the
 *   order is flagged refund_due so staff return the money.
 */
export async function handlePaymentEvent(db: DB, provider: string, evt: PaymentEvent): Promise<EventResult> {
  const result = await db.transaction(async (tx): Promise<EventResult> => {
    const first = await tx.insert(paymentEvents).values({ provider, eventId: evt.eventId, payload: evt })
      .onConflictDoNothing().returning({ id: paymentEvents.id });
    if (!first.length) return "duplicate";

    const [pay] = await tx.select().from(payments)
      .where(and(eq(payments.provider, provider), eq(payments.providerRef, evt.ref))).for("update");
    if (!pay) return "unknown_ref";
    if (pay.status === "succeeded") return "duplicate";
    const [order] = await tx.select().from(orders).where(eq(orders.id, pay.orderId)).for("update");

    if (evt.status === "failed") {
      await tx.update(payments).set({ status: "failed" }).where(eq(payments.id, pay.id));
      return "failed_recorded";
    }
    if (evt.amountCents !== pay.amountCents) {
      await audit(tx, pay.storeId, "amount_mismatch", pay.orderId, null, { billed: pay.amountCents, notified: evt.amountCents });
      await notifyOrder(tx, order, "amount_mismatch");
      return "amount_mismatch";
    }
    await tx.update(payments).set({ status: "succeeded", feeCents: evt.feeCents ?? 0, settledAt: new Date(), providerChargeId: evt.chargeId ?? null })
      .where(eq(payments.id, pay.id));

    if (order.status === "pending_payment") {
      await setStatus(tx, order.id, "confirmed", { holdExpiresAt: null });
      await audit(tx, order.storeId, "paid_online", order.id, null, { ref: evt.ref });
      await notifyOrder(tx, order, "paid");
      return "applied";
    }
    if (order.status === "expired" || order.status === "cancelled") {
      const lines = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
      try {
        await tx.transaction((sp) => reserveStock(sp, order, lines));
        await setStatus(tx, order.id, "confirmed", { holdExpiresAt: null });
        await audit(tx, order.storeId, "paid_after_expiry", order.id, null);
        await notifyOrder(tx, order, "paid");
        return "applied";
      } catch (e) {
        if (!(e instanceof OrderError)) throw e;
        await setStatus(tx, order.id, "refund_due");
        await audit(tx, order.storeId, "paid_but_sold_out", order.id, null);
        await notifyOrder(tx, order, "refund_due");
        return "refund_due";
      }
    }
    // A second successful charge for an order that is already settled (the customer paid
    // on two payment pages): keep the money on record so staff can see it and refund it.
    await audit(tx, order.storeId, "extra_payment", order.id, null, { ref: evt.ref, amountCents: evt.amountCents });
    await notifyOrder(tx, order, "extra_payment");
    return "applied";
  });
  // The messages written above are committed now; send them without waiting for the next round.
  noticeAdded();
  return result;
}

// ---------- staff actions ----------

export async function loadForStaff(tx: Tx, storeId: number, orderId: number): Promise<Order> {
  const [o] = await tx.select().from(orders).where(and(eq(orders.id, orderId), eq(orders.storeId, storeId))).for("update");
  if (!o) throw new OrderError("no_order");
  return o;
}

export async function paidCents(db: DB | Tx, orderId: number): Promise<number> {
  const [{ n }] = await db.select({ n: sql<number>`coalesce(sum(${payments.amountCents}), 0)::int` })
    .from(payments).where(and(eq(payments.orderId, orderId), eq(payments.status, "succeeded")));
  return n;
}

/** Money received for an order, before refunds. What is still owed is the total less this. */
export async function chargedCents(db: DB | Tx, orderId: number): Promise<number> {
  const [{ n }] = await db.select({ n: sql<number>`coalesce(sum(${payments.amountCents}), 0)::int` })
    .from(payments).where(and(eq(payments.orderId, orderId), eq(payments.kind, "charge"), eq(payments.status, "succeeded")));
  return n;
}

/** Staff confirm a cash order after contacting the customer; only now does it take stock. */
export async function confirmCashOrder(db: DB, storeId: number, orderId: number, staffId: number) {
  await db.transaction(async (tx) => {
    const o = await loadForStaff(tx, storeId, orderId);
    if (o.status !== "pending_confirm") throw new OrderError("bad_status");
    const lines = await tx.select().from(orderItems).where(eq(orderItems.orderId, o.id));
    await reserveStock(tx, o, lines);
    await setStatus(tx, o.id, "confirmed");
    await audit(tx, storeId, "cash_confirmed", o.id, staffId);
  });
}

const NEXT: Partial<Record<OrderStatus, OrderStatus[]>> = {
  confirmed: ["ready"],
  ready: ["out_for_delivery", "completed"],
  out_for_delivery: ["completed", "ready"],
};

export interface AdvanceOpts { cashCollected?: boolean; deliveredPhoto?: string }

/**
 * Move an order forward. Completing an order that still owes money requires
 * the staff member to state that cash was collected, which records the payment.
 */
export async function advanceOrder(db: DB, storeId: number, orderId: number, to: OrderStatus, staffId: number, opts: AdvanceOpts = {}) {
  await db.transaction(async (tx) => {
    const o = await loadForStaff(tx, storeId, orderId);
    if (!NEXT[o.status]?.includes(to)) throw new OrderError("bad_status");
    if (to === "out_for_delivery" && o.fulfil !== "delivery") throw new OrderError("bad_status");
    if (to === "completed") {
      const owed = o.totalCents - (await chargedCents(tx, o.id));
      if (owed > 0) {
        if (!opts.cashCollected) throw new OrderError("unpaid", { owedCents: owed });
        await tx.insert(payments).values({
          storeId, orderId: o.id, kind: "charge", method: "cash", amountCents: owed,
          status: "succeeded", staffId, settledAt: new Date(),
        });
      }
    }
    await setStatus(tx, o.id, to, opts.deliveredPhoto ? { deliveredPhoto: opts.deliveredPhoto } : {});
    await audit(tx, storeId, "status_" + to, o.id, staffId, { cashCollected: !!opts.cashCollected });
  });
}

/** Cancel and give the stock back. Money already received stays on record until refunded. */
export async function cancelOrder(db: DB, storeId: number, orderId: number, staffId: number, opts: { noShow?: boolean; reason?: string } = {}) {
  await db.transaction(async (tx) => {
    const o = await loadForStaff(tx, storeId, orderId);
    if (!["pending_confirm", "pending_payment", "confirmed", "ready", "out_for_delivery"].includes(o.status)) throw new OrderError("bad_status");
    await releaseStock(tx, o);
    await setStatus(tx, o.id, "cancelled");
    // A QR payment the customer reported but staff never saw is no longer awaited.
    await tx.update(payments).set({ status: "expired" }).where(and(eq(payments.orderId, o.id), eq(payments.method, "qr"), eq(payments.status, "pending")));
    if (opts.noShow && o.customerId) {
      await tx.update(customers).set({ noShowCount: sql`${customers.noShowCount} + 1` }).where(eq(customers.id, o.customerId));
    }
    await audit(tx, storeId, opts.noShow ? "no_show" : "cancelled", o.id, staffId, { reason: opts.reason ?? "" });
  });
}

/** "transfer": staff send the money back from the store's bank account themselves and record it here. */
export type RefundMode = "original" | "cash" | "credit" | "transfer";

/**
 * Return part or all of what an order has paid. Recorded as a negative payment
 * under the same order, with the reason and the staff member.
 */
export async function refundOrder(db: DB, storeId: number, orderId: number, amountCents: number, mode: RefundMode, reason: string, staffId: number) {
  if (!Number.isInteger(amountCents) || amountCents <= 0) throw new OrderError("bad_amount");
  if (!reason.trim()) throw new OrderError("reason_required");
  const { refundId, charge } = await db.transaction(async (tx) => {
    const o = await loadForStaff(tx, storeId, orderId);
    // Refunds still being sent to the provider count against what can be returned.
    const [{ n: available }] = await tx.select({ n: sql<number>`coalesce(sum(${payments.amountCents}), 0)::int` }).from(payments)
      .where(and(eq(payments.orderId, o.id), sql`(${payments.status} = 'succeeded' or (${payments.kind} = 'refund' and ${payments.status} = 'pending'))`));
    if (amountCents > available) throw new OrderError("refund_exceeds_paid", { paidCents: available });
    const [charge] = await tx.select().from(payments).where(and(
      eq(payments.orderId, o.id), eq(payments.kind, "charge"), eq(payments.method, "online"), eq(payments.status, "succeeded"),
    ));
    if (mode === "original" && !charge) throw new OrderError("no_online_payment");
    const viaProvider = mode === "original";
    const [row] = await tx.insert(payments).values({
      storeId, orderId: o.id, kind: "refund", amountCents: -amountCents,
      // A refund through the provider is only final once the provider accepts it.
      status: viaProvider ? "pending" : "succeeded", settledAt: viaProvider ? null : new Date(),
      method: viaProvider ? "online" : mode === "transfer" ? "qr" : mode, provider: viaProvider ? charge.provider : null,
      reason: reason.trim(), staffId,
    }).returning({ id: payments.id });
    if (!viaProvider && o.status === "refund_due" && amountCents === available) await setStatus(tx, o.id, "cancelled");
    await audit(tx, storeId, "refund", o.id, staffId, { amountCents, mode, reason });
    return { refundId: row.id, charge: viaProvider ? charge : null };
  });
  if (!charge) return;
  try {
    await getProvider(charge.provider!).refund(charge.providerRef!, amountCents, charge.providerChargeId);
  } catch (e) {
    await db.update(payments).set({ status: "failed" }).where(eq(payments.id, refundId));
    await audit(db, storeId, "refund_failed", orderId, staffId, { error: String(e) });
    throw new OrderError("refund_failed");
  }
  await db.transaction(async (tx) => {
    await tx.update(payments).set({ status: "succeeded", settledAt: new Date() }).where(eq(payments.id, refundId));
    const o = await loadForStaff(tx, storeId, orderId);
    if (o.status === "refund_due" && (await paidCents(tx, o.id)) === 0) await setStatus(tx, o.id, "cancelled");
  });
}

/**
 * Staff move an order to another day or time slot, after agreeing it with the
 * customer. The slot's usual limit is not applied: it is the store's call.
 */
export async function rescheduleOrder(db: DB, storeId: number, orderId: number, fulfilDate: string, slot: string, staffId: number, now = new Date()) {
  const [store] = await db.select().from(stores).where(eq(stores.id, storeId));
  const s = store.settings;
  await db.transaction(async (tx) => {
    const o = await loadForStaff(tx, storeId, orderId);
    if (!["confirmed", "ready"].includes(o.status)) throw new OrderError("bad_status");
    const slots = o.fulfil === "delivery" ? s.deliverySlots : s.pickupSlots;
    const local = localParts(now, s.timezone);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fulfilDate) || fulfilDate < local.date || !slots.includes(slot)) throw new OrderError("bad_slot");
    // A slot that has already ended today is not a time anyone can still come.
    if (fulfilDate === local.date && slotEnd(slot) <= local.minutes) throw new OrderError("bad_slot");
    if (fulfilDate === o.fulfilDate && slot === o.slot) return;
    await tx.update(orders).set({ fulfilDate, slot, updatedAt: new Date() }).where(eq(orders.id, o.id));
    await audit(tx, storeId, "rescheduled", o.id, staffId, { from: `${o.fulfilDate} ${o.slot}`, to: `${fulfilDate} ${slot}` });
  });
}

/** Statuses whose stock is taken and which the kitchen must prepare. */
export const PREP_STATUSES: OrderStatus[] = ["confirmed", "ready", "out_for_delivery", "completed"];
