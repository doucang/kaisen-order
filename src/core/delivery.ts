import crypto from "node:crypto";
import { and, desc, eq, inArray, lt } from "drizzle-orm";
import type { DB } from "@/db/client";
import { deliveries, orders, payments, stores } from "@/db/schema";
import { courierMode, getCourier } from "@/delivery";
import type { CourierProvider, CourierState, CourierStatus } from "@/delivery/provider";
import { courierProblem, deliveryConf, quoteDelivery } from "./courier";
import { advanceOrder, audit, cancelOrder, chargedCents, loadForStaff, setStatus } from "./orders";
import { noticeAdded, notify } from "./notify";
import { localParts } from "./time";
import { OrderError } from "./types";

export type Delivery = typeof deliveries.$inferSelect;

/** A driver is being found or is on the way. */
export const ACTIVE: CourierStatus[] = ["assigning", "on_going", "picked_up"];
const OVER: Delivery["status"][] = ["completed", "canceled", "rejected", "expired", "returned"];

/** The newest courier booking of an order, if it has one. */
export async function currentDelivery(db: DB, orderId: number): Promise<Delivery | undefined> {
  const [d] = await db.select().from(deliveries).where(eq(deliveries.orderId, orderId)).orderBy(desc(deliveries.id)).limit(1);
  return d;
}

/**
 * Call a driver for a delivery order that is packed (or about to be).
 * The price is asked again now, because the price shown at checkout has
 * lapsed; the store pays this one from its courier wallet.
 */
export async function bookCourier(
  db: DB, storeId: number, orderId: number, staffId: number,
  opts: { serviceType?: string; early?: boolean; now?: Date } = {}, courier: CourierProvider = getCourier(),
): Promise<Delivery> {
  const [store] = await db.select().from(stores).where(eq(stores.id, storeId));
  const conf = deliveryConf(store.settings);
  const serviceType = opts.serviceType || conf.serviceType;

  // Reserve the booking first, so two taps cannot call two drivers.
  const { order, slot } = await db.transaction(async (tx) => {
    const o = await loadForStaff(tx, storeId, orderId);
    if (o.fulfil !== "delivery" || !["confirmed", "ready"].includes(o.status)) throw new OrderError("bad_status");
    if (o.lat == null || o.lng == null) throw new OrderError("no_pin");
    // A practice order "paid" on the simulated payment page took no money. A real driver costs real money.
    if (courierMode() === "live") {
      const [mock] = await tx.select({ id: payments.id }).from(payments)
        .where(and(eq(payments.orderId, o.id), eq(payments.kind, "charge"), eq(payments.provider, "mock"), eq(payments.status, "succeeded")));
      if (mock) throw new OrderError("mock_paid");
    }
    // A driver comes within minutes, so calling one days ahead is a mistake unless staff say otherwise.
    const today = localParts(opts.now ?? new Date(), store.settings.timezone).date;
    if (o.fulfilDate !== today && !opts.early) throw new OrderError("not_today", { fulfilDate: o.fulfilDate });
    const open = await tx.select({ id: deliveries.id }).from(deliveries).where(and(eq(deliveries.orderId, o.id), inArray(deliveries.status, ACTIVE)));
    if (open.length) throw new OrderError("courier_active");
    const [row] = await tx.insert(deliveries).values({
      storeId, orderId: o.id, provider: courier.name, ref: "pending_" + crypto.randomBytes(8).toString("hex"),
      status: "assigning", serviceType, feeCents: 0, staffId,
    }).returning();
    return { order: o, slot: row };
  });

  try {
    const quote = await quoteDelivery(store.settings, { lat: order.lat!, lng: order.lng!, address: order.address }, { serviceType, lang: order.lang, fresh: true }, courier);
    const remarks = [order.addressDetail, order.note, `Fresh sashimi, keep cool, deliver promptly. Order ${order.code}`].filter(Boolean).join(" | ");
    const booked = await courier.book({
      quote, orderCode: order.code,
      sender: { name: conf.pickup.name || store.nameEn || store.nameZh, phone: conf.pickup.phone },
      recipient: { name: order.customerName, phone: order.customerPhone, remarks },
    });
    return await db.transaction(async (tx) => {
      const [row] = await tx.update(deliveries).set({
        ref: booked.ref, status: booked.status, feeCents: booked.feeCents ?? quote.feeCents, distanceM: quote.distanceM,
        shareLink: booked.shareLink ?? null, driverName: booked.driver?.name ?? null, driverPhone: booked.driver?.phone ?? null,
        driverPlate: booked.driver?.plate ?? null, updatedAt: new Date(),
      }).where(eq(deliveries.id, slot.id)).returning();
      const o = await loadForStaff(tx, storeId, orderId);
      if (o.status === "confirmed") await setStatus(tx, o.id, "ready");
      await tx.update(orders).set({ deliveryCostCents: row.feeCents }).where(eq(orders.id, o.id));
      await audit(tx, storeId, "courier_booked", o.id, staffId, { provider: courier.name, ref: row.ref, feeCents: row.feeCents, serviceType });
      return row;
    });
  } catch (e) {
    await db.delete(deliveries).where(eq(deliveries.id, slot.id));
    throw courierProblem(e);
  }
}

/**
 * Apply what the courier says about a delivery. The order follows the driver:
 * collected means out for delivery, delivered means completed. A driver who
 * drops out leaves the order packed and waiting for another call.
 */
export async function applyCourierState(db: DB, provider: string, state: CourierState): Promise<"applied" | "unknown_ref" | "ignored"> {
  const result = await db.transaction(async (tx): Promise<"applied" | "unknown_ref" | "ignored"> => {
    const [d] = await tx.select().from(deliveries).where(and(eq(deliveries.provider, provider), eq(deliveries.ref, state.ref))).for("update");
    if (!d) return "unknown_ref";
    // Notifications can arrive late or twice; a finished delivery does not reopen.
    if (OVER.includes(d.status)) return "ignored";
    const driver = state.driver === undefined ? {} : {
      driverName: state.driver?.name ?? null, driverPhone: state.driver?.phone ?? null, driverPlate: state.driver?.plate ?? null,
    };
    await tx.update(deliveries).set({
      status: state.status, ...driver, updatedAt: new Date(),
      ...(state.feeCents != null ? { feeCents: state.feeCents } : {}), ...(state.shareLink ? { shareLink: state.shareLink } : {}),
    }).where(eq(deliveries.id, d.id));
    if (state.status === d.status) return "applied";

    const o = await loadForStaff(tx, d.storeId, d.orderId);
    if (state.status === "picked_up" && ["confirmed", "ready"].includes(o.status)) {
      await setStatus(tx, o.id, "out_for_delivery");
    } else if (state.status === "completed" && ["confirmed", "ready", "out_for_delivery"].includes(o.status)) {
      // Delivered orders are prepaid; one that somehow still owes money is left for staff.
      if (o.totalCents - (await chargedCents(tx, o.id)) <= 0) await setStatus(tx, o.id, "completed");
    } else if (["canceled", "rejected", "expired"].includes(state.status) && o.status === "out_for_delivery") {
      await setStatus(tx, o.id, "ready");
    }
    // A trip that fell through leaves a packed order sitting in the shop until someone calls again.
    if (["canceled", "rejected", "expired"].includes(state.status) && ["confirmed", "ready", "out_for_delivery"].includes(o.status)) {
      const why = state.status === "expired" ? "一直没有司机接单" : state.status === "rejected" ? "司机接单后退单了" : "这一趟被取消了";
      await notify(tx, {
        storeId: d.storeId, kind: "courier_failed", title: `${o.code} 的车没叫成，请重新叫车`, body: `${why}。东西还在店里的话，打开订单按“重新叫车”。`,
        url: `/admin?q=${o.code}`, orderId: o.id, dedupe: `courier_failed:${d.id}`,
      });
    }
    if (state.feeCents != null) await tx.update(orders).set({ deliveryCostCents: state.feeCents }).where(eq(orders.id, o.id));
    await audit(tx, d.storeId, "courier_" + state.status, o.id, null, { ref: d.ref, driver: state.driver?.name ?? null });
    return "applied";
  });
  noticeAdded();
  return result;
}

async function active(db: DB, storeId: number, orderId: number): Promise<Delivery> {
  const [d] = await db.select().from(deliveries)
    .where(and(eq(deliveries.storeId, storeId), eq(deliveries.orderId, orderId), inArray(deliveries.status, ACTIVE))).orderBy(desc(deliveries.id)).limit(1);
  if (!d) throw new OrderError("bad_status");
  return d;
}

/** Call the driver off. The courier decides whether that is still allowed. */
export async function cancelCourier(db: DB, storeId: number, orderId: number, staffId: number) {
  const d = await active(db, storeId, orderId);
  try {
    await getCourier(d.provider).cancel(d.ref);
  } catch (e) {
    throw courierProblem(e);
  }
  await db.transaction(async (tx) => {
    await tx.update(deliveries).set({ status: "canceled", updatedAt: new Date() }).where(eq(deliveries.id, d.id));
    const o = await loadForStaff(tx, storeId, orderId);
    if (o.status === "out_for_delivery") await setStatus(tx, o.id, "ready");
    await audit(tx, storeId, "courier_called_off", o.id, staffId, { ref: d.ref });
  });
}

/** Offer the driver more, while none has taken the job yet. */
export async function tipCourier(db: DB, storeId: number, orderId: number, tipCents: number, staffId: number) {
  if (!Number.isInteger(tipCents) || tipCents <= 0 || tipCents > 10_000) throw new OrderError("bad_amount");
  const d = await active(db, storeId, orderId);
  if (d.status !== "assigning" || tipCents <= d.tipCents) throw new OrderError("bad_status");
  const courier = getCourier(d.provider);
  if (!courier.addTip) throw new OrderError("courier_unavailable");
  try {
    await courier.addTip(d.ref, tipCents);
  } catch (e) {
    throw courierProblem(e);
  }
  await db.update(deliveries).set({ tipCents, updatedAt: new Date() }).where(eq(deliveries.id, d.id));
  await audit(db, storeId, "courier_tip", orderId, staffId, { ref: d.ref, tipCents });
}

/** What a make-believe driver can do next, for trying the system out before the courier account is live. */
export const DRIVER_STEPS: Partial<Record<Delivery["status"], CourierStatus[]>> = {
  assigning: ["on_going", "expired"], on_going: ["picked_up", "rejected"], picked_up: ["completed"],
};
const PRETEND_DRIVER = { name: "Ali（模拟司机）", phone: "+60123456789", plate: "WXY 1234" };

/**
 * Play the driver from the back office. The courier's sandbox takes bookings
 * but no driver ever accepts one, so the rest of the journey can only be
 * shown this way. Refused once real drivers are being booked.
 *
 * The trip is first cut loose from the courier's booking (it becomes one of
 * the stand-in's), so that what the sandbox still says about it is ignored.
 */
export async function pretendDriver(db: DB, storeId: number, orderId: number, next: CourierStatus, staffId: number) {
  if (courierMode() === "live") throw new OrderError("bad_status");
  const d = await active(db, storeId, orderId);
  if (d.ref.startsWith("pending_") || !DRIVER_STEPS[d.status]?.includes(next)) throw new OrderError("bad_status");
  let ref = d.ref;
  if (d.provider !== "mock") {
    ref = "mock_" + crypto.randomBytes(10).toString("hex");
    await db.update(deliveries).set({ provider: "mock", ref, shareLink: null, updatedAt: new Date() }).where(eq(deliveries.id, d.id));
    await getCourier(d.provider).cancel(d.ref).catch((e) => console.warn("sandbox booking not cancelled", d.ref, e instanceof Error ? e.message : e));
  }
  await audit(db, storeId, "driver_pretended", orderId, staffId, { status: next });
  await applyCourierState(db, "mock", { ref, status: next, driver: next === "expired" ? null : PRETEND_DRIVER });
}

/**
 * Ask the courier about deliveries that are under way and have not been
 * heard from for a while. Covers a notification that never arrived.
 */
export async function syncCouriers(db: DB, storeId: number, olderThanMs = 20_000) {
  const stale = await db.select().from(deliveries).where(and(
    eq(deliveries.storeId, storeId), inArray(deliveries.status, ACTIVE), lt(deliveries.updatedAt, new Date(Date.now() - olderThanMs)),
  ));
  for (const d of stale) {
    const courier = getCourier(d.provider);
    if (!courier.get || d.ref.startsWith("pending_")) continue;
    try {
      await applyCourierState(db, d.provider, await courier.get(d.ref));
    } catch (e) {
      console.warn("courier sync failed", d.ref, e);
    }
  }
}

/** Cancel an order, calling off its driver first. If the driver can no longer be called off, the order stays. */
export async function cancelOrderAndCourier(db: DB, storeId: number, orderId: number, staffId: number, opts: { noShow?: boolean; reason?: string } = {}) {
  const [live] = await db.select({ id: deliveries.id }).from(deliveries)
    .where(and(eq(deliveries.storeId, storeId), eq(deliveries.orderId, orderId), inArray(deliveries.status, ACTIVE)));
  if (live) await cancelCourier(db, storeId, orderId, staffId);
  await cancelOrder(db, storeId, orderId, staffId, opts);
}

/**
 * Staff say the goods are back in the store after a delivery that did not
 * work out. The trip is closed as returned, so a late "completed" from the
 * courier (the return leg) cannot mark the order delivered.
 */
export async function returnToStore(db: DB, storeId: number, orderId: number, staffId: number) {
  await advanceOrder(db, storeId, orderId, "ready", staffId, {});
  await db.update(deliveries).set({ status: "returned", updatedAt: new Date() })
    .where(and(eq(deliveries.storeId, storeId), eq(deliveries.orderId, orderId), inArray(deliveries.status, ACTIVE)));
}

/** The address a courier company calls. Always answers 200 for anything it could read, as couriers retry otherwise. */
export async function processCourierWebhook(db: DB, provider: string, rawBody: string, headers: Headers, path: string): Promise<{ http: number; result: string }> {
  let courier: CourierProvider;
  try {
    courier = getCourier(provider);
  } catch {
    return { http: 404, result: "unknown_provider" };
  }
  let state: CourierState | null;
  try {
    state = await courier.parseWebhook(rawBody, headers, path);
  } catch (e) {
    console.warn("courier notification rejected", provider, e instanceof Error ? e.message : e);
    return { http: 401, result: "rejected" };
  }
  if (!state) return { http: 200, result: "ignored" };
  return { http: 200, result: await applyCourierState(db, provider, state) };
}
