"use server";
import { z } from "zod";
import { getDb } from "@/db/client";
import { claimQrPaid, expireHolds, placeOrder, retryPayment } from "@/core/orders";
import { getOrderByToken } from "@/core/reports";
import { redirect } from "next/navigation";
import { OrderError } from "@/core/types";
import { getStore } from "@/core/catalog";
import { headers } from "next/headers";
import { quoteDelivery } from "@/core/courier";
import { allow, clientIp } from "@/core/ratelimit";

/** One visitor may not flood the shop. Visitors whose address the proxy did not pass on share a wider allowance. */
async function calm(what: string, max: number, windowMs: number): Promise<boolean> {
  const ip = clientIp(await headers());
  return ip ? allow(`${what}:${ip}`, max, windowMs) : allow(`${what}:unknown`, max * 10, windowMs);
}

const Input = z.object({
  channel: z.enum(["preorder", "sameday"]),
  batchId: z.number().int().optional(),
  fulfil: z.enum(["pickup", "delivery"]),
  fulfilDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  slot: z.string().max(20),
  items: z.array(z.object({
    productId: z.number().int(),
    qty: z.number().int().min(1).max(50),
    options: z.array(z.object({ groupId: z.string(), choiceId: z.string() })).optional(),
  })).min(1).max(40),
  name: z.string().max(80),
  phone: z.string().max(30),
  address: z.string().max(300).optional(),
  postcode: z.string().max(10).optional(),
  addressDetail: z.string().max(200).optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  placeId: z.string().max(300).nullable().optional(),
  shownFeeCents: z.number().int().min(0).optional(),
  note: z.string().max(500).optional(),
  payMethod: z.enum(["online", "cash", "qr"]),
  lang: z.enum(["zh", "en"]),
});

export type SubmitResult = { ok: true; url: string; orderUrl: string; code: string } | { ok: false; code: string; detail?: Record<string, unknown> };

/** Called from the checkout form. Everything is checked and priced again on the server. */
export async function submitOrder(storeSlug: string, raw: unknown): Promise<SubmitResult> {
  const parsed = Input.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "other" };
  if (!(await calm("order", 8, 10 * 60_000))) return { ok: false, code: "slow_down" };
  try {
    const db = await getDb();
    const { order, payUrl } = await placeOrder(db, storeSlug, parsed.data);
    const orderUrl = `/${storeSlug}/o/${order.token}`;
    return { ok: true, url: payUrl ?? orderUrl, orderUrl, code: order.code };
  } catch (e) {
    if (e instanceof OrderError) return { ok: false, code: e.code, detail: e.detail };
    console.error("submitOrder failed", e);
    return { ok: false, code: "other" };
  }
}

/** "Pay now" on the order page when the earlier attempt failed. */
export async function payAgain(storeSlug: string, token: string) {
  let url = `/${storeSlug}/o/${token}`;
  try {
    url = await retryPayment(await getDb(), storeSlug, token);
  } catch (e) {
    if (!(e instanceof OrderError)) throw e;
  }
  redirect(url);
}

/** "I have paid" under the store's QR on the order page. Staff still have to see the money. */
export async function saidPaid(storeSlug: string, token: string) {
  if (/^[\w-]{8,80}$/.test(token) && (await calm("paid", 20, 10 * 60_000))) {
    try {
      await claimQrPaid(await getDb(), storeSlug, token);
    } catch (e) {
      if (!(e instanceof OrderError)) throw e;
    }
  }
  redirect(`/${storeSlug}/o/${token}`);
}

/** Where the orders noted on a phone stand now. The tokens are the secret links the phone already holds. */
export async function myOrderStates(storeSlug: string, tokens: unknown): Promise<Record<string, string>> {
  const list = z.array(z.string().regex(/^[\w-]{8,80}$/)).max(8).safeParse(tokens);
  if (!list.success || !(await calm("mine", 60, 5 * 60_000))) return {};
  const db = await getDb();
  const store = await getStore(db, storeSlug);
  if (!store) return {};
  await expireHolds(db);
  const out: Record<string, string> = {};
  for (const token of list.data) {
    const o = await getOrderByToken(db, store.id, token);
    if (o) out[token] = o.status;
  }
  return out;
}

const Where = z.object({
  lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180),
  address: z.string().max(300), lang: z.enum(["zh", "en"]),
});
export type FeeResult = { ok: true; courierFeeCents: number; distanceM: number } | { ok: false; code: string; detail?: Record<string, unknown> };

/** The courier's price for delivering to a pin, shown at checkout before the order is placed. */
export async function quoteFee(storeSlug: string, raw: unknown): Promise<FeeResult> {
  const parsed = Where.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "other" };
  if (!(await calm("quote", 40, 5 * 60_000))) return { ok: false, code: "slow_down" };
  try {
    const store = await getStore(await getDb(), storeSlug);
    if (!store) return { ok: false, code: "other" };
    const { lat, lng, address, lang } = parsed.data;
    const q = await quoteDelivery(store.settings, { lat, lng, address }, { lang });
    return { ok: true, courierFeeCents: q.feeCents, distanceM: q.distanceM };
  } catch (e) {
    if (e instanceof OrderError) return { ok: false, code: e.code, detail: e.detail };
    console.error("quoteFee failed", e);
    return { ok: false, code: "courier_unavailable" };
  }
}
