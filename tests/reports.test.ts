import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { DB } from "@/db/client";
import { createTestDb } from "./db";
import { seedIfEmpty } from "@/db/seed";
import { batches, payments, products, staff, stores } from "@/db/schema";
import { getMenu } from "@/core/catalog";
import { advanceOrder, confirmCashOrder, handlePaymentEvent, placeOrder, refundOrder, type PlaceOrderInput } from "@/core/orders";
import { dayClose, getOrderByToken, listOrders, prepList, recordCashCount } from "@/core/reports";
import { localDayRange, localParts, toLocalInput, zonedToUtc } from "@/core/time";
import { hashPin, readSession, signSession, verifyPin } from "@/core/auth";
import { processWebhook } from "@/payments/webhook";
import { signMock } from "@/payments/mock";

const NOW = new Date("2026-12-22T06:00:00Z"); // 14:00 in Kuala Lumpur
const TZ = "Asia/Kuala_Lumpur";
let db: DB, storeId: number, staffId: number, batchId: number, fulfilDate: string, ids: number[];

beforeEach(async () => {
  db = await createTestDb();
  await seedIfEmpty(db, NOW);
  const [s] = await db.select().from(stores);
  storeId = s.id;
  // Cash is off unless a store turns it on; the day-close sums below include cash.
  await db.update(stores).set({ settings: { ...s.settings, acceptCash: true, delivery: { pricing: "zones" } } }).where(eq(stores.id, s.id));
  [{ id: staffId }] = await db.select().from(staff).where(eq(staff.role, "owner"));
  const [b] = await db.select().from(batches);
  batchId = b.id; fulfilDate = b.fulfilDates[0];
  ids = (await db.select().from(products)).map((p) => p.id);
});

const pre = (over: Partial<PlaceOrderInput> = {}): PlaceOrderInput => ({
  channel: "preorder", batchId, fulfil: "pickup", fulfilDate, slot: "12:00-14:00",
  items: [{ productId: ids[4], qty: 2 }], name: "Test", phone: "0125550100", payMethod: "online", ...over,
});
const payOnline = async (orderId: number) => {
  const [p] = await db.select().from(payments).where(eq(payments.orderId, orderId));
  await handlePaymentEvent(db, "mock", { eventId: "e" + p.id, ref: p.providerRef!, status: "succeeded", amountCents: p.amountCents, feeCents: 120 });
};

describe("time helpers", () => {
  it("converts store time to instants and back", () => {
    expect(zonedToUtc("2026-12-24T20:00", TZ).toISOString()).toBe("2026-12-24T12:00:00.000Z");
    expect(toLocalInput(new Date("2026-12-24T12:00:00Z"), TZ)).toBe("2026-12-24T20:00");
    expect(localDayRange("2026-12-22", TZ).map((d) => d.toISOString())).toEqual(["2026-12-21T16:00:00.000Z", "2026-12-22T16:00:00.000Z"]);
    expect(zonedToUtc("2026-07-01T09:30", "Europe/London").toISOString()).toBe("2026-07-01T08:30:00.000Z");
    expect(localParts(new Date("2026-12-22T17:30:00Z"), TZ)).toEqual({ date: "2026-12-23", minutes: 90 });
  });
});

describe("staff sign-in", () => {
  it("checks PINs and rejects tampered or expired sessions", () => {
    const h = hashPin("4821");
    expect(verifyPin("4821", h)).toBe(true);
    expect(verifyPin("4822", h)).toBe(false);
    const tok = signSession({ staffId: 1, storeId: 1, role: "staff", name: "a", exp: Date.now() + 1000 });
    expect(readSession(tok)?.role).toBe("staff");
    const forged = Buffer.from(JSON.stringify({ staffId: 1, storeId: 1, role: "owner", name: "a", exp: Date.now() + 1e6 })).toString("base64url");
    expect(readSession(forged + "." + tok.split(".")[1])).toBeNull();
    expect(readSession(tok, Date.now() + 5000)).toBeNull();
    expect(readSession("junk")).toBeNull();
  });
});

describe("webhook entry point", () => {
  it("accepts only correctly signed notifications from the active provider", async () => {
    const { order } = await placeOrder(db, "kaisen", pre(), NOW);
    const [p] = await db.select().from(payments).where(eq(payments.orderId, order.id));
    const body = JSON.stringify({ eventId: "w1", ref: p.providerRef, status: "succeeded", amountCents: p.amountCents });
    expect((await processWebhook(db, "mock", body, new Headers({ "x-mock-signature": "00" }))).http).toBe(401);
    expect((await processWebhook(db, "mock", body, new Headers())).http).toBe(401);
    expect((await processWebhook(db, "hitpay", body, new Headers())).http).toBe(404);
    const tampered = body.replace(String(p.amountCents), "1");
    expect((await processWebhook(db, "mock", tampered, new Headers({ "x-mock-signature": signMock(body) }))).http).toBe(401);
    expect(await processWebhook(db, "mock", body, new Headers({ "x-mock-signature": signMock(body) }))).toEqual({ http: 200, result: "applied" });
    expect((await getOrderByToken(db, storeId, order.token))?.status).toBe("confirmed");
  });
});

describe("finding an order", () => {
  it("looks up by code, name or phone without mixing them up", async () => {
    // Every phone here starts 012, like the digits inside the order codes.
    const a = await placeOrder(db, "kaisen", pre({ name: "Aminah", phone: "0123456789" }), NOW);
    const b = await placeOrder(db, "kaisen", pre({ name: "Ben", phone: "0125550100" }), NOW);
    const find = async (search: string) => (await listOrders(db, storeId, { search })).map((o) => o.code).sort();
    expect(await find(a.order.code)).toEqual([a.order.code]);
    expect(await find(b.order.code.toLowerCase())).toEqual([b.order.code]);
    expect(await find("amin")).toEqual([a.order.code]);
    expect(await find("012 555 0100")).toEqual([b.order.code]);
    expect(await find("+60123456789")).toEqual([a.order.code]);
    expect(await find("012")).toEqual([a.order.code, b.order.code].sort());
    expect(await find("2")).toEqual([b.order.code]); // too short for a phone: the code only
  });
});

describe("menu, prep list and day close", () => {
  it("shows what is left and which slots are open", async () => {
    await placeOrder(db, "kaisen", pre({ items: [{ productId: ids[4], qty: 5 }] }), NOW);
    const [store] = await db.select().from(stores);
    const m = await getMenu(db, store, NOW);
    expect(m.preorder?.products.find((p) => p.id === ids[4])?.left).toBe(7);
    expect(m.slotUsage[`${fulfilDate}|pickup|12:00-14:00`]).toBe(1);
    expect(m.sameday.state).toBe("open");
    expect(m.sameday.pickupSlots).toEqual(["17:00-20:00"]);
    expect(m.sameday.products.map((p) => p.id)).not.toContain(ids[4]);
    expect((await getMenu(db, store, new Date("2026-12-22T13:00:00Z"))).sameday.state).toBe("closed");
    expect((await getMenu(db, store, new Date("2026-12-30T06:00:00Z"))).preorder).toBeNull();
  });

  it("adds up the kitchen list and the day's money", async () => {
    const a = await placeOrder(db, "kaisen", pre(), NOW);
    await payOnline(a.order.id);
    const b = await placeOrder(db, "kaisen", pre({ payMethod: "cash", slot: "17:00-20:00", items: [{ productId: ids[4], qty: 1 }, { productId: ids[5], qty: 3 }] }), NOW);
    const c = await placeOrder(db, "kaisen", pre({ payMethod: "cash", items: [{ productId: ids[5], qty: 1 }] }), NOW);
    await confirmCashOrder(db, storeId, b.order.id, staffId);

    const prep = await prepList(db, storeId, fulfilDate);
    const kin = prep.find((r) => r.productId === ids[4])!;
    expect(kin.confirmed).toBe(3);
    expect(kin.bySlot).toEqual({ "pickup|12:00-14:00": 2, "pickup|17:00-20:00": 1 });
    expect(prep.find((r) => r.productId === ids[5])).toMatchObject({ confirmed: 3, unconfirmed: 1 });

    await advanceOrder(db, storeId, b.order.id, "ready", staffId);
    await advanceOrder(db, storeId, b.order.id, "completed", staffId, { cashCollected: true });
    await refundOrder(db, storeId, b.order.id, 4000, "cash", "one portion short", staffId);
    await refundOrder(db, storeId, a.order.id, 5200, "original", "one portion short", staffId);
    const today = localParts(new Date(), TZ).date;
    const close = await dayClose(db, storeId, today, TZ);
    expect(close).toMatchObject({ onlineCents: 10400, onlineFeeCents: 120, cashCents: 17200, refundCashCents: 4000, refundOnlineCents: 5200, countedCents: null });
    expect(close.cashRows.map((r) => r.amountCents)).toEqual([17200, -4000]);
    await recordCashCount(db, storeId, staffId, today, 13200);
    expect((await dayClose(db, storeId, today, TZ)).countedCents).toBe(13200);

    const open = await listOrders(db, storeId, { statuses: ["pending_confirm"] });
    expect(open.map((o) => o.id)).toEqual([c.order.id]);
    expect(open[0].items).toHaveLength(1);
    expect(open[0]).toMatchObject({ paidCents: 0, owedCents: 4000 });
    const [done] = await listOrders(db, storeId, { statuses: ["completed"] });
    expect(done).toMatchObject({ paidCents: 13200, refundedCents: 4000, owedCents: 0 });
  });
});
