import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { DB } from "@/db/client";
import { createTestDb } from "./db";
import { seedIfEmpty } from "@/db/seed";
import { batches, deliveries, orders, payments, products, staff, stores } from "@/db/schema";
import { handlePaymentEvent, placeOrder, refundOrder, type PlaceOrderInput } from "@/core/orders";
import {
  applyCourierState, bookCourier, cancelCourier, cancelOrderAndCourier, pretendDriver, processCourierWebhook, returnToStore, tipCourier,
} from "@/core/delivery";
import { getMenu } from "@/core/catalog";
import { quoteDelivery } from "@/core/courier";
import { dayClose, listOrders } from "@/core/reports";
import { mockCourier, signMockCourier } from "@/delivery/mock";
import { CourierError, type CourierProvider, type CourierState } from "@/delivery/provider";
import { OrderError } from "@/core/types";

// 2026-12-22 14:00 in Kuala Lumpur. The sample store collects from the city centre (3.139, 101.6869).
const NOW = new Date("2026-12-22T06:00:00Z");
const NEAR = { address: "Sample Residences, Jalan Sample", addressDetail: "B-12-3", lat: 3.1488, lng: 101.7133 }; // about 3 km
const FAR = { address: "Far Away, Seremban", lat: 2.7297, lng: 101.9381 }; // about 55 km
let db: DB, storeId: number, staffId: number, batchId: number, fulfilDate: string, P: number[];

beforeEach(async () => {
  db = await createTestDb();
  await seedIfEmpty(db, NOW);
  [{ id: storeId }] = await db.select().from(stores);
  [{ id: staffId }] = await db.select().from(staff);
  const [b] = await db.select().from(batches);
  batchId = b.id; fulfilDate = b.fulfilDates[0];
  P = (await db.select().from(products)).map((p) => p.id);
});

const send = (over: Partial<PlaceOrderInput> = {}): PlaceOrderInput => ({
  channel: "preorder", batchId, fulfil: "delivery", fulfilDate, slot: "11:00-13:00", ...NEAR,
  items: [{ productId: P[4], qty: 2 }], name: "Test", phone: "012-555 0100", payMethod: "online", lang: "zh", ...over,
});
const code = async (fn: () => Promise<unknown>) => {
  try { await fn(); } catch (e) { if (e instanceof OrderError) return e.code; throw e; }
  return "no_error";
};
const paid = async (over: Partial<PlaceOrderInput> = {}) => {
  const { order } = await placeOrder(db, "kaisen", send(over), NOW, mockCourier);
  const [p] = await db.select().from(payments).where(eq(payments.orderId, order.id));
  await handlePaymentEvent(db, "mock", { eventId: "e" + p.id, ref: p.providerRef!, status: "succeeded", amountCents: p.amountCents });
  return order;
};
const status = async (id: number) => (await db.select().from(orders).where(eq(orders.id, id)))[0].status;
const trip = async (orderId: number) => (await db.select().from(deliveries).where(eq(deliveries.orderId, orderId))).at(-1)!;
const DRIVER = { name: "Ali", phone: "+60123456789", plate: "WXY 1234" };
const say = (ref: string, s: CourierState["status"], extra: Partial<CourierState> = {}) => applyCourierState(db, "mock", { ref, status: s, driver: DRIVER, ...extra });

describe("checkout with courier pricing", () => {
  it("charges the courier's price for the pin and records the distance", async () => {
    const quote = await mockCourier.quote({ from: { lat: 3.139, lng: 101.6869, address: "" }, to: NEAR, serviceType: "MOTORCYCLE", lang: "zh" });
    const { order } = await placeOrder(db, "kaisen", send({ shownFeeCents: quote.feeCents }), NOW, mockCourier);
    expect(order.deliveryFeeCents).toBe(quote.feeCents);
    expect(order.totalCents).toBe(10400 + quote.feeCents);
    expect(order.distanceM).toBe(quote.distanceM);
    expect(order.deliveryMethod).toBe("lalamove");
  });

  it("needs a pin, refuses addresses beyond the limit, and takes no cash", async () => {
    expect(await code(() => placeOrder(db, "kaisen", send({ lat: null, lng: null }), NOW, mockCourier))).toBe("pin_required");
    const [{ settings }] = await db.select().from(stores);
    await db.update(stores).set({ settings: { ...settings, delivery: { ...settings.delivery, maxKm: 20 } } });
    expect(await code(() => placeOrder(db, "kaisen", send({ ...FAR }), NOW, mockCourier))).toBe("too_far");
    expect(await code(() => placeOrder(db, "kaisen", send({ payMethod: "cash" }), NOW, mockCourier))).toBe("cash_off");
    expect(await code(() => placeOrder(db, "kaisen", send({ fulfil: "pickup", slot: "12:00-14:00", payMethod: "cash" }), NOW, mockCourier))).toBe("cash_off");
    expect(await db.select().from(orders)).toHaveLength(0);
  });

  it("refuses to charge a fee other than the one shown, and says the new one", async () => {
    let err: OrderError | undefined;
    await placeOrder(db, "kaisen", send({ shownFeeCents: 100 }), NOW, mockCourier).catch((e) => { err = e; });
    expect(err?.code).toBe("fee_changed");
    expect(err?.detail.feeCents).toBeGreaterThan(100);
    expect(await db.select().from(orders)).toHaveLength(0);
  });

  it("charges the fee on a big order unless the store has set a free-delivery threshold, and tells the customer when the courier is down", async () => {
    const big = await placeOrder(db, "kaisen", send({ items: [{ productId: P[3], qty: 2 }] }), NOW, mockCourier);
    expect(big.order.totalCents - big.order.deliveryFeeCents).toBeGreaterThanOrEqual(20000);
    expect(big.order.deliveryFeeCents).toBeGreaterThan(0);
    const [{ settings }] = await db.select().from(stores);
    await db.update(stores).set({ settings: { ...settings, freeDeliveryMinCents: 20000 } });
    const free = await placeOrder(db, "kaisen", send({ items: [{ productId: P[3], qty: 2 }], shownFeeCents: 0, phone: "012-555 0102" }), NOW, mockCourier);
    expect(free.order.deliveryFeeCents).toBe(0);
    const down: CourierProvider = { ...mockCourier, quote: async () => { throw new CourierError("unavailable"); } };
    expect(await code(() => placeOrder(db, "kaisen", send(), NOW, down))).toBe("courier_unavailable");
  });
});

describe("calling a driver", () => {
  it("books once, follows the driver to delivered, and completes the order", async () => {
    const o = await paid();
    const d = await bookCourier(db, storeId, o.id, staffId, { early: true }, mockCourier);
    expect(d).toMatchObject({ status: "assigning", provider: "mock", serviceType: "MOTORCYCLE" });
    expect(await status(o.id)).toBe("ready");
    expect(await code(() => bookCourier(db, storeId, o.id, staffId, { early: true }, mockCourier))).toBe("courier_active");

    await say(d.ref, "on_going");
    expect(await status(o.id)).toBe("ready");
    expect((await trip(o.id)).driverName).toBe("Ali");
    await say(d.ref, "picked_up");
    expect(await status(o.id)).toBe("out_for_delivery");
    await say(d.ref, "completed");
    expect(await status(o.id)).toBe("completed");
    // A late or repeated notification changes nothing.
    expect(await say(d.ref, "on_going")).toBe("ignored");
    expect(await status(o.id)).toBe("completed");
    const [view] = await listOrders(db, storeId, { ids: [o.id] });
    expect(view.courier?.status).toBe("completed");
    expect(view.deliveryCostCents).toBe(d.feeCents);
  });

  it("leaves the order packed when the driver falls through, and lets staff call again", async () => {
    const o = await paid();
    const first = await bookCourier(db, storeId, o.id, staffId, { early: true }, mockCourier);
    await say(first.ref, "on_going");
    await say(first.ref, "rejected");
    expect(await status(o.id)).toBe("ready");
    const second = await bookCourier(db, storeId, o.id, staffId, { serviceType: "CAR", early: true }, mockCourier);
    expect(second.ref).not.toBe(first.ref);
    expect(second.feeCents).toBeGreaterThan(first.feeCents);
    await say(second.ref, "expired");
    expect(await status(o.id)).toBe("ready");
  });

  it("only calls for paid delivery orders that have a pin, and books nothing when the courier refuses", async () => {
    const unpaid = (await placeOrder(db, "kaisen", send(), NOW, mockCourier)).order;
    expect(await code(() => bookCourier(db, storeId, unpaid.id, staffId, {}, mockCourier))).toBe("bad_status");
    const pickup = await paid({ fulfil: "pickup", slot: "12:00-14:00" });
    expect(await code(() => bookCourier(db, storeId, pickup.id, staffId, {}, mockCourier))).toBe("bad_status");
    const o = await paid();
    const broke: CourierProvider = { ...mockCourier, book: async () => { throw new CourierError("no_credit"); } };
    expect(await code(() => bookCourier(db, storeId, o.id, staffId, { early: true }, broke))).toBe("courier_no_credit");
    expect(await db.select().from(deliveries)).toHaveLength(0);
    expect(await status(o.id)).toBe("confirmed");
  });

  it("does not call a driver days ahead unless staff insist", async () => {
    const o = await paid();
    expect(await code(() => bookCourier(db, storeId, o.id, staffId, { now: NOW }, mockCourier))).toBe("not_today");
    expect(await db.select().from(deliveries)).toHaveLength(0);
    // On the day itself (12:00 in Kuala Lumpur) it goes through without asking.
    const onTheDay = new Date(fulfilDate + "T04:00:00Z");
    expect((await bookCourier(db, storeId, o.id, staffId, { now: onTheDay }, mockCourier)).status).toBe("assigning");
  });

  it("keeps a cancelled order in front of staff until the money is back", async () => {
    const o = await paid();
    await cancelOrderAndCourier(db, storeId, o.id, staffId, {});
    expect((await listOrders(db, storeId, { unrefunded: true })).map((x) => x.id)).toEqual([o.id]);
    await refundOrder(db, storeId, o.id, o.totalCents, "original", "cancelled", staffId);
    expect(await listOrders(db, storeId, { unrefunded: true })).toHaveLength(0);
    const unpaid = (await placeOrder(db, "kaisen", send(), NOW, mockCourier)).order;
    await cancelOrderAndCourier(db, storeId, unpaid.id, staffId, {});
    expect(await listOrders(db, storeId, { unrefunded: true })).toHaveLength(0);
  });

  it("adds a tip while waiting and calls the driver off", async () => {
    const o = await paid();
    const d = await bookCourier(db, storeId, o.id, staffId, { early: true }, mockCourier);
    await tipCourier(db, storeId, o.id, 200, staffId);
    expect((await trip(o.id)).tipCents).toBe(200);
    expect(await code(() => tipCourier(db, storeId, o.id, 200, staffId))).toBe("bad_status");
    await cancelCourier(db, storeId, o.id, staffId);
    expect((await trip(o.id)).status).toBe("canceled");
    expect(await status(o.id)).toBe("ready");
    expect(await say(d.ref, "on_going")).toBe("ignored");
    expect(await code(() => cancelCourier(db, storeId, o.id, staffId))).toBe("bad_status");
  });

  it("calls the driver off when the order is cancelled", async () => {
    const o = await paid();
    await bookCourier(db, storeId, o.id, staffId, { early: true }, mockCourier);
    await cancelOrderAndCourier(db, storeId, o.id, staffId, { reason: "customer asked" });
    expect(await status(o.id)).toBe("cancelled");
    expect((await trip(o.id)).status).toBe("canceled");
  });

  it("keeps a returned order out of 'delivered' when the courier closes the trip later", async () => {
    const o = await paid();
    const d = await bookCourier(db, storeId, o.id, staffId, { early: true }, mockCourier);
    await say(d.ref, "on_going");
    await say(d.ref, "picked_up");
    await returnToStore(db, storeId, o.id, staffId);
    expect(await status(o.id)).toBe("ready");
    expect((await trip(o.id)).status).toBe("returned");
    expect(await say(d.ref, "completed")).toBe("ignored");
    expect(await status(o.id)).toBe("ready");
  });
});

describe("courier notifications and the day's delivery money", () => {
  it("accepts only signed notifications", async () => {
    const o = await paid();
    const d = await bookCourier(db, storeId, o.id, staffId, { early: true }, mockCourier);
    const body = JSON.stringify({ ref: d.ref, status: "on_going", driver: DRIVER });
    expect(await processCourierWebhook(db, "mock", body, new Headers({ "x-mock-signature": "nope" }), "")).toMatchObject({ http: 401 });
    expect((await trip(o.id)).status).toBe("assigning");
    expect(await processCourierWebhook(db, "mock", body, new Headers({ "x-mock-signature": signMockCourier(body) }), "")).toEqual({ http: 200, result: "applied" });
    expect((await trip(o.id)).status).toBe("on_going");
    expect(await processCourierWebhook(db, "nobody", body, new Headers(), "")).toMatchObject({ http: 404 });
    const other = JSON.stringify({ ref: "mock_unknown", status: "completed" });
    expect(await processCourierWebhook(db, "mock", other, new Headers({ "x-mock-signature": signMockCourier(other) }), "")).toEqual({ http: 200, result: "unknown_ref" });
  });

  it("sets delivery fees collected against what the trips cost", async () => {
    const a = await paid();
    const b = await paid();
    const c = await paid();
    const da = await bookCourier(db, storeId, a.id, staffId, { early: true }, mockCourier);
    await say(da.ref, "on_going"); await say(da.ref, "picked_up"); await say(da.ref, "completed");
    // b: the first driver is called off before coming (free), the second one delivers with a tip.
    await bookCourier(db, storeId, b.id, staffId, { early: true }, mockCourier);
    await cancelCourier(db, storeId, b.id, staffId);
    const db2 = await bookCourier(db, storeId, b.id, staffId, { early: true }, mockCourier);
    await tipCourier(db, storeId, b.id, 300, staffId);
    await say(db2.ref, "on_going");
    const today = new Date().toISOString().slice(0, 10);
    const close = await dayClose(db, storeId, today, "UTC");
    // c was never sent, so it is not part of the day's courier money.
    expect(c.deliveryFeeCents).toBeGreaterThan(0);
    expect(close.deliveryFeesCents).toBe(a.deliveryFeeCents + b.deliveryFeeCents);
    expect(close.courierCostCents).toBe(da.feeCents + db2.feeCents + 300);
    expect(close.courierRows.map((r) => [r.orderCode, r.trips])).toEqual([[a.code, 1], [b.code, 1]]);
  });
});

describe("playing the driver while no real one can come", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("walks a sandbox booking through to delivered and ignores the sandbox afterwards", async () => {
    vi.stubEnv("DELIVERY_PROVIDER", "lalamove");
    const o = await paid();
    await bookCourier(db, storeId, o.id, staffId, { early: true }, mockCourier);
    await db.update(deliveries).set({ provider: "lalamove", ref: "LALA1" }).where(eq(deliveries.orderId, o.id));

    expect(await code(() => pretendDriver(db, storeId, o.id, "completed", staffId))).toBe("bad_status");
    await pretendDriver(db, storeId, o.id, "on_going", staffId);
    const d = await trip(o.id);
    expect(d.provider).toBe("mock");
    expect(d.status).toBe("on_going");
    expect(d.driverName).toContain("模拟");
    expect(await applyCourierState(db, "lalamove", { ref: "LALA1", status: "canceled", driver: null })).not.toBe("applied");

    await pretendDriver(db, storeId, o.id, "picked_up", staffId);
    expect(await status(o.id)).toBe("out_for_delivery");
    await pretendDriver(db, storeId, o.id, "completed", staffId);
    expect(await status(o.id)).toBe("completed");
  });

  it("is refused once real drivers are being booked", async () => {
    const o = await paid();
    await bookCourier(db, storeId, o.id, staffId, { early: true }, mockCourier);
    vi.stubEnv("DELIVERY_PROVIDER", "lalamove");
    vi.stubEnv("LALAMOVE_ENV", "production");
    expect(await code(() => pretendDriver(db, storeId, o.id, "on_going", staffId))).toBe("bad_status");
    expect((await trip(o.id)).status).toBe("assigning");
  });

  it("never sends a real driver for an order paid on the simulated payment page", async () => {
    const o = await paid();
    vi.stubEnv("DELIVERY_PROVIDER", "lalamove");
    vi.stubEnv("LALAMOVE_ENV", "production");
    expect(await code(() => bookCourier(db, storeId, o.id, staffId, { early: true }, mockCourier))).toBe("mock_paid");
    expect(await db.select().from(deliveries)).toHaveLength(0);
    expect((await listOrders(db, storeId, { ids: [o.id] }))[0].mockPaid).toBe(true);
  });
});

describe("when the courier does not give a price", () => {
  const settings = async () => (await db.select().from(stores))[0].settings;
  const failing = (times: number, e: Error) => {
    let calls = 0;
    const courier: CourierProvider = { ...mockCourier, quote: (r) => { calls++; return calls <= times ? Promise.reject(e) : mockCourier.quote(r); } };
    return { courier, calls: () => calls };
  };

  it("asks once more after a hiccup", async () => {
    const f = failing(1, new CourierError("unavailable", "Lalamove 500"));
    const q = await quoteDelivery(await settings(), NEAR, {}, f.courier);
    expect(q.feeCents).toBeGreaterThan(0);
    expect(f.calls()).toBe(2);
  });

  it("says so at once when the address is outside the courier's area", async () => {
    const f = failing(9, new CourierError("out_of_area", "ERR_OUT_OF_SERVICE_AREA"));
    expect(await code(async () => quoteDelivery(await settings(), NEAR, {}, f.courier))).toBe("out_of_area");
    expect(f.calls()).toBe(1);
  });
});

it("delivers any distance the courier takes when the store has set no limit", async () => {
  const { order } = await placeOrder(db, "kaisen", send({ ...FAR }), NOW, mockCourier);
  expect(order.distanceM).toBeGreaterThan(50_000);
});

it("keeps the pick-up contact off the customer's page", async () => {
  const [{ settings }] = await db.select().from(stores);
  await db.update(stores).set({ settings: { ...settings, delivery: { ...settings.delivery, pickup: { lat: 3.02, lng: 101.61, address: "58 Jalan Sample", name: "Secret Person", phone: "60111222333" } } } });
  const [store] = await db.select().from(stores);
  const sent = JSON.stringify(await getMenu(db, store, NOW));
  expect(sent).not.toContain("Secret Person");
  expect(sent).not.toContain("60111222333");
});
