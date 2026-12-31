import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { DB } from "@/db/client";
import { createTestDb } from "./db";
import { seedIfEmpty } from "@/db/seed";
import { batchItems, batches, orders, payments, staff } from "@/db/schema";
import { placeOrder, refundOrder } from "@/core/orders";
import { processWebhook } from "@/payments/webhook";
import { OrderError } from "@/core/types";

const NOW = new Date("2026-12-22T06:00:00Z");
const SALT = "test-salt";
let db: DB;
let calls: { url: string; headers: Record<string, string>; body: string }[];
let reply: (url: string) => { status: number; body: unknown };

const sign = (body: string, salt = SALT) => crypto.createHmac("sha256", salt).update(body).digest("hex");
const notice = (body: string, over: Record<string, string> = {}) =>
  processWebhook(db, "hitpay", body, new Headers({ "Hitpay-Signature": sign(body), "Hitpay-Event-Type": "completed", "Hitpay-Event-Object": "payment_request", ...over }));
const completed = (id: string, amount: string, over: Record<string, unknown> = {}) => JSON.stringify({
  id, amount, currency: "myr", status: "completed", reference_number: "K0001",
  payments: [{ id: "pay-uuid-1", status: "succeeded", amount, fees: "1.04" }], ...over,
});

beforeEach(async () => {
  db = await createTestDb();
  await seedIfEmpty(db, NOW);
  vi.stubEnv("PAYMENT_PROVIDER", "hitpay");
  vi.stubEnv("HITPAY_API_KEY", "test-key");
  vi.stubEnv("HITPAY_SALT", SALT);
  vi.stubEnv("SITE_URL", "https://shop.example.com/");
  calls = [];
  reply = (url) => (url.endsWith("/payment-requests")
    ? { status: 201, body: { id: "pr-uuid-1", url: "https://securecheckout.sandbox.hit-pay.com/payment-request/@shop/pr-uuid-1/checkout", status: "pending" } }
    : { status: 200, body: { id: "rf-1", payment_id: "pay-uuid-1", status: "succeeded" } });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
    const r = reply(url);
    return new Response(JSON.stringify(r.body), { status: r.status });
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function order() {
  const [b] = await db.select().from(batches);
  const [{ productId }] = await db.select().from(batchItems).where(eq(batchItems.batchId, b.id));
  return placeOrder(db, "kaisen", {
    channel: "preorder", batchId: b.id, fulfil: "pickup", fulfilDate: b.fulfilDates[0], slot: "12:00-14:00",
    items: [{ productId, qty: 1 }], name: "陈小姐", phone: "012-555 0100", payMethod: "online", lang: "zh",
  }, NOW);
}

describe("HitPay", () => {
  it("opens a payment page for the order's amount and sends the customer back to their order", async () => {
    const { order: o, payUrl } = await order();
    expect(payUrl).toContain("hit-pay.com/payment-request/");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.sandbox.hit-pay.com/v1/payment-requests");
    expect(calls[0].headers["X-BUSINESS-API-KEY"]).toBe("test-key");
    const sent = new URLSearchParams(calls[0].body);
    expect(Object.fromEntries(sent)).toMatchObject({
      amount: (o.totalCents / 100).toFixed(2), currency: "MYR", reference_number: o.code, redirect_url: `https://shop.example.com/kaisen/o/${o.token}`,
    });
    const [p] = await db.select().from(payments).where(eq(payments.orderId, o.id));
    expect([p.provider, p.providerRef, p.status]).toEqual(["hitpay", "pr-uuid-1", "pending"]);
  });

  it("confirms the order only on a correctly signed completed notice, once", async () => {
    const { order: o } = await order();
    const body = completed("pr-uuid-1", (o.totalCents / 100).toFixed(2));
    expect(await processWebhook(db, "hitpay", body, new Headers({ "Hitpay-Signature": sign(body, "wrong") }))).toEqual({ http: 401, result: "bad_signature" });
    expect(await processWebhook(db, "hitpay", body, new Headers())).toEqual({ http: 401, result: "bad_signature" });
    expect((await db.select().from(orders).where(eq(orders.id, o.id)))[0].status).toBe("pending_payment");

    expect(await notice(body)).toEqual({ http: 200, result: "applied" });
    const [p] = await db.select().from(payments).where(eq(payments.orderId, o.id));
    expect([p.status, p.feeCents, p.providerChargeId]).toEqual(["succeeded", 104, "pay-uuid-1"]);
    expect((await db.select().from(orders).where(eq(orders.id, o.id)))[0].status).toBe("confirmed");
    expect((await notice(body)).result).toBe("duplicate");
  });

  it("ignores notices that are not a completed payment, and holds an order paid in the wrong amount or currency", async () => {
    const { order: o } = await order();
    const amount = (o.totalCents / 100).toFixed(2);
    const pending = completed("pr-uuid-1", amount, { status: "pending" });
    expect(await notice(pending)).toEqual({ http: 200, result: "ignored" });
    expect(await notice(completed("pr-uuid-1", amount), { "Hitpay-Event-Object": "charge" })).toEqual({ http: 200, result: "ignored" });
    expect((await notice(completed("pr-uuid-1", amount, { currency: "sgd" }))).result).toBe("amount_mismatch");
    expect((await db.select().from(orders).where(eq(orders.id, o.id)))[0].status).toBe("pending_payment");
    // The mock provider's address does not accept HitPay's notices, and the other way round.
    expect((await processWebhook(db, "mock", pending, new Headers())).http).toBe(404);
  });

  it("refunds through HitPay by the payment's own id, and reports a refusal", async () => {
    const { order: o } = await order();
    await notice(completed("pr-uuid-1", (o.totalCents / 100).toFixed(2)));
    const [{ id: staffId }] = await db.select().from(staff);
    await refundOrder(db, o.storeId, o.id, 1000, "original", "少了一份", staffId);
    const refund = calls.at(-1)!;
    expect(refund.url).toBe("https://api.sandbox.hit-pay.com/v1/refund");
    expect(JSON.parse(refund.body)).toEqual({ amount: 10, payment_id: "pay-uuid-1" });

    reply = () => ({ status: 422, body: { message: "Refund is not supported for this payment method" } });
    const err = await refundOrder(db, o.storeId, o.id, 500, "original", "再退一点", staffId).catch((e) => e);
    expect(err).toBeInstanceOf(OrderError);
    expect((err as OrderError).code).toBe("refund_failed");
    const rows = await db.select().from(payments).where(eq(payments.orderId, o.id));
    expect(rows.filter((r) => r.kind === "refund").map((r) => r.status).sort()).toEqual(["failed", "succeeded"]);
  });

  it("uses the live address only when told to", async () => {
    vi.stubEnv("HITPAY_ENV", "production");
    await order();
    expect(calls[0].url).toBe("https://api.hit-pay.com/v1/payment-requests");
  });
});
