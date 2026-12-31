import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { DB } from "@/db/client";
import { createTestDb } from "./db";
import { seedIfEmpty } from "@/db/seed";
import { batchItems, batches, orders, payments, products, staff, stores, customers } from "@/db/schema";
import {
  advanceOrder, cancelOrder, confirmCashOrder, expireHolds, handlePaymentEvent, paidCents, placeOrder, refundOrder, retryPayment,
  type PlaceOrderInput,
} from "@/core/orders";
import { OrderError } from "@/core/types";
import { localParts } from "@/core/time";

// 2026-12-22 14:00 in Kuala Lumpur
const NOW = new Date("2026-12-22T06:00:00Z");
let db: DB;
let storeId: number, staffId: number, batchId: number, fulfilDate: string;
let P: Record<string, number>;

beforeEach(async () => {
  db = await createTestDb();
  await seedIfEmpty(db, NOW);
  const [s] = await db.select().from(stores);
  storeId = s.id;
  // These tests cover the set-up a store can still switch on: fixed zone fees and cash.
  // The default (courier quotes, online payment only) is covered in delivery.test.ts.
  await db.update(stores).set({ settings: { ...s.settings, acceptCash: true, freeDeliveryMinCents: 20000, delivery: { pricing: "zones" } } }).where(eq(stores.id, s.id));
  [{ id: staffId }] = await db.select().from(staff).where(eq(staff.role, "owner"));
  const [b] = await db.select().from(batches);
  batchId = b.id; fulfilDate = b.fulfilDates[0];
  const ps = await db.select().from(products);
  P = { bowl: ps[0].id, engawa: ps[1].id, duo: ps[2].id, family: ps[3].id, kinmedai: ps[4].id, salmon: ps[5].id, rice: ps[6].id };
});

const pre = (over: Partial<PlaceOrderInput> = {}): PlaceOrderInput => ({
  channel: "preorder", batchId, fulfil: "pickup", fulfilDate, slot: "12:00-14:00",
  items: [{ productId: P.kinmedai, qty: 2 }], name: "Test", phone: "012-555 0100", payMethod: "online", ...over,
});
const code = async (fn: () => Promise<unknown>) => {
  try { await fn(); } catch (e) { if (e instanceof OrderError) return e.code; throw e; }
  return "no_error";
};
const reserved = async (productId: number) =>
  (await db.select().from(batchItems).where(eq(batchItems.productId, productId)))[0].reserved;
const pay = async (orderId: number, over: { amountCents?: number; eventId?: string } = {}) => {
  const [p] = await db.select().from(payments).where(eq(payments.orderId, orderId));
  return handlePaymentEvent(db, "mock", {
    eventId: over.eventId ?? "evt_" + p.providerRef, ref: p.providerRef!, status: "succeeded",
    amountCents: over.amountCents ?? p.amountCents,
  });
};
const status = async (id: number) => (await db.select().from(orders).where(eq(orders.id, id)))[0].status;

describe("online pre-order", () => {
  it("prices on the server, holds stock, and confirms only on the provider event", async () => {
    const { order, payUrl } = await placeOrder(db, "kaisen", pre(), NOW);
    expect(order.totalCents).toBe(10400);
    expect(order.status).toBe("pending_payment");
    expect(order.customerPhone).toBe("60125550100");
    expect(payUrl).toMatch(/^\/pay\/mock\//);
    expect(await reserved(P.kinmedai)).toBe(2);
    expect(await pay(order.id)).toBe("applied");
    expect(await status(order.id)).toBe("confirmed");
    expect(await paidCents(db, order.id)).toBe(10400);
  });

  it("applies the same notification once", async () => {
    const { order } = await placeOrder(db, "kaisen", pre(), NOW);
    expect(await pay(order.id)).toBe("applied");
    expect(await pay(order.id)).toBe("duplicate");
    expect(await pay(order.id, { eventId: "another-id" })).toBe("duplicate");
    expect(await paidCents(db, order.id)).toBe(10400);
  });

  it("rejects a notification whose amount differs from the bill", async () => {
    const { order } = await placeOrder(db, "kaisen", pre(), NOW);
    expect(await pay(order.id, { amountCents: 100 })).toBe("amount_mismatch");
    expect(await status(order.id)).toBe("pending_payment");
    expect(await paidCents(db, order.id)).toBe(0);
  });

  it("never sells more than the batch limit", async () => {
    await placeOrder(db, "kaisen", pre({ items: [{ productId: P.kinmedai, qty: 10 }] }), NOW);
    expect(await code(() => placeOrder(db, "kaisen", pre({ items: [{ productId: P.kinmedai, qty: 3 }] }), NOW))).toBe("sold_out");
    expect(await reserved(P.kinmedai)).toBe(10);
    await placeOrder(db, "kaisen", pre({ items: [{ productId: P.kinmedai, qty: 2 }] }), NOW);
    expect(await reserved(P.kinmedai)).toBe(12);
  });

  it("takes nothing when one product in the cart is short", async () => {
    const items = [{ productId: P.salmon, qty: 1 }, { productId: P.kinmedai, qty: 13 }];
    expect(await code(() => placeOrder(db, "kaisen", pre({ items }), NOW))).toBe("sold_out");
    expect(await reserved(P.salmon)).toBe(0);
  });

  it("releases an unpaid hold after the hold time", async () => {
    const { order } = await placeOrder(db, "kaisen", pre(), NOW);
    expect(await expireHolds(db, new Date(NOW.getTime() + 14 * 60_000))).toBe(0);
    expect(await expireHolds(db, new Date(NOW.getTime() + 16 * 60_000))).toBe(1);
    expect(await status(order.id)).toBe("expired");
    expect(await reserved(P.kinmedai)).toBe(0);
  });

  it("re-takes stock when money arrives after expiry, or flags a refund if sold out", async () => {
    const late = new Date(NOW.getTime() + 16 * 60_000);
    const a = await placeOrder(db, "kaisen", pre({ items: [{ productId: P.kinmedai, qty: 12 }] }), NOW);
    await expireHolds(db, late);
    expect(await pay(a.order.id)).toBe("applied");
    expect(await status(a.order.id)).toBe("confirmed");
    expect(await reserved(P.kinmedai)).toBe(12);

    const b = await placeOrder(db, "kaisen", pre({ items: [{ productId: P.salmon, qty: 16 }] }), NOW);
    await expireHolds(db, late);
    await placeOrder(db, "kaisen", pre({ items: [{ productId: P.salmon, qty: 16 }] }), late);
    expect(await pay(b.order.id)).toBe("refund_due");
    expect(await status(b.order.id)).toBe("refund_due");
    await refundOrder(db, storeId, b.order.id, b.order.totalCents, "original", "sold out", staffId);
    expect(await status(b.order.id)).toBe("cancelled");
    expect(await paidCents(db, b.order.id)).toBe(0);
  });

  it("checks cut-off, date, slot and options", async () => {
    const [b] = await db.select().from(batches);
    expect(await code(() => placeOrder(db, "kaisen", pre(), new Date(b.cutoffAt.getTime() + 1000)))).toBe("past_cutoff");
    expect(await code(() => placeOrder(db, "kaisen", pre({ fulfilDate: "2026-12-23" }), NOW))).toBe("bad_date");
    expect(await code(() => placeOrder(db, "kaisen", pre({ slot: "09:00-10:00" }), NOW))).toBe("bad_slot");
    expect(await code(() => placeOrder(db, "kaisen", pre({ items: [{ productId: P.duo, qty: 1, options: [{ groupId: "pack", choiceId: "nope" }] }] }), NOW))).toBe("option_unknown");
    const { order } = await placeOrder(db, "kaisen", pre({ items: [{ productId: P.duo, qty: 1, options: [{ groupId: "pack", choiceId: "ice" }] }] }), NOW);
    expect(order.totalCents).toBe(10000);
  });
});

describe("payment retries", () => {
  const event = (ref: string, status: "succeeded" | "failed", amountCents: number) =>
    handlePaymentEvent(db, "mock", { eventId: "e_" + ref + status, ref, status, amountCents });

  it("opens a new payment page after a failed attempt and keeps the hold", async () => {
    const { order, payUrl } = await placeOrder(db, "kaisen", pre(), NOW);
    expect(await retryPayment(db, "kaisen", order.token, NOW)).toBe(payUrl);
    const [first] = await db.select().from(payments).where(eq(payments.orderId, order.id));
    expect(await event(first.providerRef!, "failed", first.amountCents)).toBe("failed_recorded");
    expect(await status(order.id)).toBe("pending_payment");
    const again = await retryPayment(db, "kaisen", order.token, NOW);
    expect(again).not.toBe(payUrl);
    const rows = await db.select().from(payments).where(eq(payments.orderId, order.id));
    const second = rows.find((r) => r.status === "pending")!;
    expect(await event(second.providerRef!, "succeeded", second.amountCents)).toBe("applied");
    expect(await status(order.id)).toBe("confirmed");
    expect(await reserved(P.kinmedai)).toBe(2);
    expect(await code(() => retryPayment(db, "kaisen", order.token, NOW))).toBe("bad_status");
  });

  it("refuses a retry once the hold has run out", async () => {
    const { order } = await placeOrder(db, "kaisen", pre(), NOW);
    expect(await code(() => retryPayment(db, "kaisen", order.token, new Date(NOW.getTime() + 16 * 60_000)))).toBe("bad_status");
    expect(await status(order.id)).toBe("expired");
  });
});

describe("order codes and roles", () => {
  it("numbers orders in sequence per store", async () => {
    const a = await placeOrder(db, "kaisen", pre(), NOW);
    const b = await placeOrder(db, "kaisen", pre({ payMethod: "cash" }), NOW);
    expect([a.order.code, b.order.code]).toEqual(["K0001", "K0002"]);
    expect(a.order.token).not.toBe(b.order.token);
  });

  it("sends out only delivery orders", async () => {
    const { order } = await placeOrder(db, "kaisen", pre(), NOW);
    await pay(order.id);
    await advanceOrder(db, storeId, order.id, "ready", staffId);
    expect(await code(() => advanceOrder(db, storeId, order.id, "out_for_delivery", staffId))).toBe("bad_status");
    await advanceOrder(db, storeId, order.id, "completed", staffId);
    expect(await status(order.id)).toBe("completed");
  });

  it("returns a failed delivery to the store for pickup the same day", async () => {
    const d = { fulfil: "delivery" as const, slot: "11:00-13:00", address: "1 Jalan Sample", postcode: "55100" };
    const { order } = await placeOrder(db, "kaisen", pre(d), NOW);
    await pay(order.id);
    await advanceOrder(db, storeId, order.id, "ready", staffId);
    await advanceOrder(db, storeId, order.id, "out_for_delivery", staffId);
    await advanceOrder(db, storeId, order.id, "ready", staffId);
    expect(await status(order.id)).toBe("ready");
    await advanceOrder(db, storeId, order.id, "completed", staffId);
    expect(await paidCents(db, order.id)).toBe(order.totalCents);
  });
});

describe("delivery", () => {
  it("keeps the map pin and unit note of a delivery, and none for a pickup", async () => {
    const pin = { address: "Sample Residences, Jalan Sample", postcode: "55100", addressDetail: " B-12-3 ", lat: 3.1488, lng: 101.7133, placeId: "place-1" };
    const sent = await placeOrder(db, "kaisen", pre({ fulfil: "delivery", slot: "11:00-13:00", ...pin }), NOW);
    expect([sent.order.lat, sent.order.lng, sent.order.placeId, sent.order.addressDetail]).toEqual([3.1488, 101.7133, "place-1", "B-12-3"]);
    const typed = await placeOrder(db, "kaisen", pre({ fulfil: "delivery", slot: "11:00-13:00", address: "1 Jalan Sample", postcode: "55100", lat: null, lng: null }), NOW);
    expect([typed.order.lat, typed.order.lng, typed.order.placeId]).toEqual([null, null, null]);
    const pickup = await placeOrder(db, "kaisen", pre({ ...pin }), NOW);
    expect([pickup.order.lat, pickup.order.placeId, pickup.order.addressDetail]).toEqual([null, null, ""]);
  });

  it("charges by postcode zone, enforces the minimum and waives the fee over the threshold", async () => {
    const d = { fulfil: "delivery" as const, slot: "11:00-13:00", address: "1 Jalan Sample", phone: "012-555 0100" };
    const near = await placeOrder(db, "kaisen", pre({ ...d, postcode: "55100" }), NOW);
    expect(near.order.deliveryFeeCents).toBe(800);
    const far = await placeOrder(db, "kaisen", pre({ ...d, postcode: "68000" }), NOW);
    expect(far.order.deliveryFeeCents).toBe(1500);
    const free = await placeOrder(db, "kaisen", pre({ ...d, postcode: "55100", items: [{ productId: P.family, qty: 2 }] }), NOW);
    d.phone = "012-555 0101"; // one number may only have three orders waiting for payment
    expect(free.order.deliveryFeeCents).toBe(0);
    expect(await code(() => placeOrder(db, "kaisen", pre({ ...d, postcode: "10000" }), NOW))).toBe("no_zone");
    expect(await code(() => placeOrder(db, "kaisen", pre({ ...d, postcode: "55100", items: [{ productId: P.rice, qty: 1 }] }), NOW))).toBe("below_delivery_min");
    expect(await code(() => placeOrder(db, "kaisen", pre({ ...d, postcode: "55100", payMethod: "cash", items: [{ productId: P.family, qty: 1 }, { productId: P.rice, qty: 2 }] }), NOW))).toBe("cash_cap");
  });

  it("stops taking orders for a full slot", async () => {
    const d = { fulfil: "delivery" as const, slot: "11:00-13:00", address: "1 Jalan Sample", postcode: "55100", items: [{ productId: P.bowl, qty: 2 }] };
    for (let i = 0; i < 8; i++) await placeOrder(db, "kaisen", pre({ ...d, phone: `012-555 02${10 + i}` }), NOW);
    expect(await code(() => placeOrder(db, "kaisen", pre(d), NOW))).toBe("slot_full");
    await placeOrder(db, "kaisen", pre({ ...d, slot: "17:00-19:00" }), NOW);
  });

  it("lets one phone number hold only three unpaid orders at a time", async () => {
    const small = { items: [{ productId: P.bowl, qty: 1 }] };
    const first = await placeOrder(db, "kaisen", pre(small), NOW);
    await placeOrder(db, "kaisen", pre(small), NOW);
    await placeOrder(db, "kaisen", pre(small), NOW);
    expect(await code(() => placeOrder(db, "kaisen", pre(small), NOW))).toBe("too_many_unpaid");
    // Someone else is not affected, and paying one frees a place.
    await placeOrder(db, "kaisen", pre({ ...small, phone: "012-555 0199" }), NOW);
    await pay(first.order.id);
    await placeOrder(db, "kaisen", pre(small), NOW);
  });
});

describe("cash", () => {
  it("holds no stock until staff confirm, then collects cash on completion", async () => {
    const { order, payUrl } = await placeOrder(db, "kaisen", pre({ payMethod: "cash" }), NOW);
    expect(payUrl).toBeNull();
    expect(order.status).toBe("pending_confirm");
    expect(await reserved(P.kinmedai)).toBe(0);
    await confirmCashOrder(db, storeId, order.id, staffId);
    expect(await reserved(P.kinmedai)).toBe(2);
    await advanceOrder(db, storeId, order.id, "ready", staffId);
    expect(await code(() => advanceOrder(db, storeId, order.id, "completed", staffId))).toBe("unpaid");
    await advanceOrder(db, storeId, order.id, "completed", staffId, { cashCollected: true });
    expect(await paidCents(db, order.id)).toBe(10400);
    const [p] = await db.select().from(payments).where(eq(payments.orderId, order.id));
    expect(p.method).toBe("cash");
    expect(p.staffId).toBe(staffId);
  });

  it("refuses to confirm when the stock has gone, and counts no-shows", async () => {
    const cash = await placeOrder(db, "kaisen", pre({ payMethod: "cash", items: [{ productId: P.kinmedai, qty: 5 }] }), NOW);
    await placeOrder(db, "kaisen", pre({ items: [{ productId: P.kinmedai, qty: 10 }] }), NOW);
    expect(await code(() => confirmCashOrder(db, storeId, cash.order.id, staffId))).toBe("sold_out");
    expect(await status(cash.order.id)).toBe("pending_confirm");
    const other = await placeOrder(db, "kaisen", pre({ payMethod: "cash", items: [{ productId: P.salmon, qty: 1 }] }), NOW);
    await confirmCashOrder(db, storeId, other.order.id, staffId);
    await cancelOrder(db, storeId, other.order.id, staffId, { noShow: true });
    expect(await reserved(P.salmon)).toBe(0);
    const [c] = await db.select().from(customers);
    expect(c.noShowCount).toBe(1);
  });
});

describe("refunds", () => {
  it("returns part of an order and never more than was paid", async () => {
    const { order } = await placeOrder(db, "kaisen", pre(), NOW);
    await pay(order.id);
    await refundOrder(db, storeId, order.id, 5200, "original", "one portion did not arrive", staffId);
    expect(await paidCents(db, order.id)).toBe(5200);
    expect(await code(() => refundOrder(db, storeId, order.id, 5201, "credit", "x", staffId))).toBe("refund_exceeds_paid");
    expect(await code(() => refundOrder(db, storeId, order.id, 100, "credit", " ", staffId))).toBe("reason_required");
    expect(await status(order.id)).toBe("confirmed");
  });

  it("does not ask the customer to pay a refund back", async () => {
    const { order } = await placeOrder(db, "kaisen", pre(), NOW);
    await pay(order.id);
    await refundOrder(db, storeId, order.id, 5200, "original", "one portion did not arrive", staffId);
    await advanceOrder(db, storeId, order.id, "ready", staffId);
    await advanceOrder(db, storeId, order.id, "completed", staffId);
    expect(await status(order.id)).toBe("completed");
    expect(await paidCents(db, order.id)).toBe(5200);
  });
});

describe("same-day orders", () => {
  const today = localParts(NOW, "Asia/Kuala_Lumpur").date;
  const sd = (over: Partial<PlaceOrderInput> = {}): PlaceOrderInput => ({
    channel: "sameday", fulfil: "pickup", fulfilDate: today, slot: "17:00-20:00",
    items: [{ productId: P.duo, qty: 2 }], name: "Walk", phone: "0125550101", payMethod: "online", ...over,
  });
  const stock = async (id: number) => (await db.select().from(products).where(eq(products.id, id)))[0].sameDayStock;

  it("draws from today's stock, not the batch", async () => {
    const { order } = await placeOrder(db, "kaisen", sd(), NOW);
    expect(await stock(P.duo)).toBe(3);
    expect(await reserved(P.duo)).toBe(0);
    expect(await code(() => placeOrder(db, "kaisen", sd({ items: [{ productId: P.duo, qty: 4 }] }), NOW))).toBe("sold_out");
    await cancelOrder(db, storeId, order.id, staffId);
    expect(await stock(P.duo)).toBe(5);
  });

  it("respects opening hours, lead time, pause and the product's channel", async () => {
    expect(await code(() => placeOrder(db, "kaisen", sd({ slot: "12:00-14:00" }), NOW))).toBe("slot_too_soon");
    expect(await code(() => placeOrder(db, "kaisen", sd(), new Date("2026-12-22T13:00:00Z")))).toBe("closed");
    expect(await code(() => placeOrder(db, "kaisen", sd({ fulfilDate: "2026-12-23" }), NOW))).toBe("bad_date");
    expect(await code(() => placeOrder(db, "kaisen", sd({ items: [{ productId: P.kinmedai, qty: 1 }] }), NOW))).toBe("not_available");
    const [s] = await db.select().from(stores);
    await db.update(stores).set({ settings: { ...s.settings, sameDayPaused: true } });
    expect(await code(() => placeOrder(db, "kaisen", sd(), NOW))).toBe("paused");
  });
});
