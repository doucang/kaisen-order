import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { DB } from "@/db/client";
import { createTestDb } from "./db";
import { seedIfEmpty } from "@/db/seed";
import { batchItems, batches, notices, orders, payments, products, staff, stores } from "@/db/schema";
import { cancelOrder, claimQrPaid, confirmQrPayment, expireHolds, placeOrder, refundOrder, retryPayment, type PlaceOrderInput } from "@/core/orders";
import { bookCourier } from "@/core/delivery";
import { dayClose, getOrderByToken, listOrders } from "@/core/reports";
import { OrderError } from "@/core/types";

// 2026-12-22 14:00 in Kuala Lumpur
const NOW = new Date("2026-12-22T06:00:00Z");
let db: DB;
let storeId: number, staffId: number, batchId: number, fulfilDate: string, kinmedai: number;

const setQr = async (on: boolean) => {
  const [s] = await db.select().from(stores);
  await db.update(stores).set({ settings: { ...s.settings, delivery: { pricing: "zones" }, payQr: { on, image: "/img/hero.jpg", payee: "TEST SHOP" } } }).where(eq(stores.id, s.id));
};
beforeEach(async () => {
  db = await createTestDb();
  await seedIfEmpty(db, NOW);
  const [s] = await db.select().from(stores);
  storeId = s.id;
  await setQr(true);
  [{ id: staffId }] = await db.select().from(staff).where(eq(staff.role, "owner"));
  const [b] = await db.select().from(batches);
  batchId = b.id; fulfilDate = b.fulfilDates[0];
  kinmedai = (await db.select().from(products))[4].id;
});

const pre = (over: Partial<PlaceOrderInput> = {}): PlaceOrderInput => ({
  channel: "preorder", batchId, fulfil: "pickup", fulfilDate, slot: "12:00-14:00",
  items: [{ productId: kinmedai, qty: 2 }], name: "Test", phone: "012-555 0100", payMethod: "qr", ...over,
});
const code = async (fn: () => Promise<unknown>) => {
  try { await fn(); } catch (e) { if (e instanceof OrderError) return e.code; throw e; }
  return "no_error";
};
const reserved = async () => (await db.select().from(batchItems).where(eq(batchItems.productId, kinmedai)))[0].reserved;
const row = async (id: number) => (await db.select().from(orders).where(eq(orders.id, id)))[0];
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);

describe("paying by the store's own QR", () => {
  it("holds stock, shows no payment page, and is confirmed only by staff", async () => {
    const { order, payUrl } = await placeOrder(db, "kaisen", pre(), NOW);
    expect(payUrl).toBeNull();
    expect(order.status).toBe("pending_payment");
    expect(await reserved()).toBe(2);
    // At least half an hour to pay, whatever the hold for the payment page is.
    expect(order.holdExpiresAt!.getTime() - NOW.getTime()).toBe(30 * 60_000);
    expect(await db.select().from(payments)).toHaveLength(0);
    expect(await code(() => retryPayment(db, "kaisen", order.token, NOW))).toBe("bad_status");

    await claimQrPaid(db, "kaisen", order.token, later(5));
    await claimQrPaid(db, "kaisen", order.token, later(6)); // pressed twice
    expect((await row(order.id)).status).toBe("pending_payment");
    expect((await row(order.id)).holdExpiresAt).toBeNull();
    expect(await db.select().from(payments)).toHaveLength(1);
    expect((await db.select().from(notices)).filter((n) => n.kind === "order_qr_claimed")).toHaveLength(1);
    const seen = await getOrderByToken(db, storeId, order.token);
    expect(seen!.qrClaimed).toBe(true);
    expect(seen!.owedCents).toBe(order.totalCents);

    // Saying so does not expire, and does not confirm.
    await expireHolds(db, later(24 * 60));
    expect((await row(order.id)).status).toBe("pending_payment");

    await confirmQrPayment(db, storeId, order.id, staffId);
    const [view] = await listOrders(db, storeId, { ids: [order.id] });
    expect(view.status).toBe("confirmed");
    expect(view.owedCents).toBe(0);
    expect(view.qrClaimed).toBe(false);
    expect(await code(() => confirmQrPayment(db, storeId, order.id, staffId))).toBe("bad_status");
    const [p] = await db.select().from(payments);
    expect(p).toMatchObject({ method: "qr", status: "succeeded", staffId, amountCents: order.totalCents });
  });

  it("lets go of an order nobody paid for, and takes it back if the money turns up", async () => {
    const { order } = await placeOrder(db, "kaisen", pre(), NOW);
    await expireHolds(db, later(31));
    expect((await row(order.id)).status).toBe("expired");
    expect(await reserved()).toBe(0);
    expect(await code(() => claimQrPaid(db, "kaisen", order.token, later(32)))).toBe("bad_status");
    await confirmQrPayment(db, storeId, order.id, staffId);
    expect((await row(order.id)).status).toBe("confirmed");
    expect(await reserved()).toBe(2);
  });

  it("staff can confirm money they saw before the customer pressed anything", async () => {
    const { order } = await placeOrder(db, "kaisen", pre(), NOW);
    await confirmQrPayment(db, storeId, order.id, staffId);
    expect((await row(order.id)).status).toBe("confirmed");
    expect(await db.select().from(payments)).toHaveLength(1);
  });

  it("a claim staff never saw is dropped with the order, and no car can be called before confirming", async () => {
    const { order } = await placeOrder(db, "kaisen", pre({ fulfil: "delivery", slot: "17:00-19:00", address: "1 Jalan Test", postcode: "50450", lat: 3.15, lng: 101.71, items: [{ productId: kinmedai, qty: 2 }] }), NOW);
    await claimQrPaid(db, "kaisen", order.token, later(1));
    expect(await code(() => bookCourier(db, storeId, order.id, staffId))).toBe("bad_status");
    await cancelOrder(db, storeId, order.id, staffId);
    expect(await reserved()).toBe(0);
    expect((await db.select().from(payments))[0].status).toBe("expired");
    expect((await getOrderByToken(db, storeId, order.token))!.qrClaimed).toBe(false);
  });

  it("refunds are sent back by hand and show on the day's close", async () => {
    const { order } = await placeOrder(db, "kaisen", pre(), NOW);
    await confirmQrPayment(db, storeId, order.id, staffId);
    expect(await code(() => refundOrder(db, storeId, order.id, 1000, "original", "x", staffId))).toBe("no_online_payment");
    await refundOrder(db, storeId, order.id, 1000, "transfer", "少了一片", staffId);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" });
    const c = await dayClose(db, storeId, today, "Asia/Kuala_Lumpur");
    expect(c.qrCents).toBe(order.totalCents);
    expect(c.refundQrCents).toBe(1000);
    expect(c.cashCents).toBe(0);
    expect(c.onlineCents).toBe(0);
  });

  it("keeps the screenshot sent with a payment, and lets it be replaced until staff confirm", async () => {
    const { order } = await placeOrder(db, "kaisen", pre(), NOW);
    expect((await claimQrPaid(db, "kaisen", order.token, later(1), "a".repeat(24) + ".webp")).replaced).toBeNull();
    expect((await getOrderByToken(db, storeId, order.token))!.qrReceipt).toBe("a".repeat(24) + ".webp");
    // A better picture replaces the first; staff are not told twice.
    expect((await claimQrPaid(db, "kaisen", order.token, later(2), "b".repeat(24) + ".webp")).replaced).toBe("a".repeat(24) + ".webp");
    expect(await db.select().from(payments)).toHaveLength(1);
    expect((await db.select().from(notices)).filter((n) => n.kind === "order_qr_claimed")).toHaveLength(1);
    await confirmQrPayment(db, storeId, order.id, staffId);
    expect((await listOrders(db, storeId, { ids: [order.id] }))[0].qrReceipt).toBe("b".repeat(24) + ".webp");
    expect(await code(() => claimQrPaid(db, "kaisen", order.token, later(3), "c".repeat(24) + ".webp"))).toBe("bad_status");
  });

  it("a screenshot can follow a payment that was first reported without one", async () => {
    const { order } = await placeOrder(db, "kaisen", pre(), NOW);
    await claimQrPaid(db, "kaisen", order.token, later(1));
    expect((await getOrderByToken(db, storeId, order.token))!.qrReceipt).toBeNull();
    await claimQrPaid(db, "kaisen", order.token, later(2), "d".repeat(24) + ".webp");
    expect((await getOrderByToken(db, storeId, order.token))!.qrReceipt).toBe("d".repeat(24) + ".webp");
  });

  it("only one way to pay is open at a time", async () => {
    expect(await code(() => placeOrder(db, "kaisen", pre({ payMethod: "online" }), NOW))).toBe("pay_method_off");
    await setQr(false);
    expect(await code(() => placeOrder(db, "kaisen", pre(), NOW))).toBe("pay_method_off");
    expect((await placeOrder(db, "kaisen", pre({ payMethod: "online" }), NOW)).payUrl).toMatch(/^\/pay\//);
  });
});
