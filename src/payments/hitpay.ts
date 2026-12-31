import crypto from "node:crypto";
import type { PaymentEvent, PaymentProvider } from "./provider";

/**
 * HitPay (https://docs.hitpayapp.com), written from the published
 * documentation and exercised against a stand-in: run it in HitPay's sandbox
 * before taking real money.
 *
 * HITPAY_API_KEY          Developers > API Keys in the HitPay dashboard
 * HITPAY_SALT             the salt of the webhook registered for payment_request.completed,
 *                         pointing at https://<site>/api/payments/webhook/hitpay
 * HITPAY_ENV=production   live payments; anything else is the sandbox
 * HITPAY_CURRENCY         defaults to MYR
 * SITE_URL                https://<site>, so HitPay can send the customer back
 */
const conf = () => {
  const key = process.env.HITPAY_API_KEY?.trim() ?? "";
  if (!key) throw new Error("HITPAY_API_KEY is not set");
  const live = process.env.HITPAY_ENV === "production";
  const site = (process.env.SITE_URL ?? "").trim().replace(/\/+$/, "");
  if (!/^https:\/\/[^/]+$/.test(site)) throw new Error("SITE_URL must be the site's https address");
  return {
    key, site, base: live ? "https://api.hit-pay.com/v1" : "https://api.sandbox.hit-pay.com/v1",
    currency: (process.env.HITPAY_CURRENCY ?? "MYR").trim().toUpperCase(),
  };
};
const money = (cents: number) => (cents / 100).toFixed(2);
const toCents = (v: unknown) => Math.round(Number(v) * 100);

async function call(path: string, body: URLSearchParams | Record<string, unknown>): Promise<Record<string, unknown>> {
  const c = conf();
  const form = body instanceof URLSearchParams;
  const res = await fetch(c.base + path, {
    method: "POST", signal: AbortSignal.timeout(15_000), body: form ? body : JSON.stringify(body),
    headers: {
      "X-BUSINESS-API-KEY": c.key, "X-Requested-With": "XMLHttpRequest",
      "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json",
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HitPay ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

interface Notice {
  id?: string; status?: string; amount?: string | number; currency?: string;
  payments?: { id?: string; status?: string; fees?: string | number }[];
}

export const hitpayProvider: PaymentProvider = {
  name: "hitpay",
  async createCharge(req) {
    const c = conf();
    const r = await call("/payment-requests", new URLSearchParams({
      amount: money(req.amountCents), currency: c.currency, reference_number: req.orderCode,
      purpose: `Order ${req.orderCode}`, name: req.customerName.slice(0, 100), redirect_url: c.site + req.returnUrl,
    }));
    if (typeof r.id !== "string" || typeof r.url !== "string" || !r.url.startsWith("https://")) throw new Error("HitPay gave no payment page");
    return { ref: r.id, payUrl: r.url };
  },
  /**
   * HitPay signs the exact bytes it sent with the webhook's salt. Only a
   * completed payment request means money arrived; everything else is
   * acknowledged and ignored.
   */
  parseWebhook(rawBody, headers) {
    const salt = process.env.HITPAY_SALT?.trim() ?? "";
    if (!salt) throw new Error("HITPAY_SALT is not set");
    const given = (headers.get("hitpay-signature") ?? "").trim().toLowerCase();
    const want = crypto.createHmac("sha256", salt).update(rawBody).digest("hex");
    if (given.length !== want.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(want))) throw new Error("bad_signature");
    const n = JSON.parse(rawBody) as Notice;
    const object = headers.get("hitpay-event-object"), type = headers.get("hitpay-event-type");
    if ((object && object !== "payment_request") || (type && type !== "completed")) return null;
    if (!n.id || n.status !== "completed") return null;
    const paid = (n.payments ?? []).filter((p) => p.status === "succeeded");
    const evt: PaymentEvent = {
      eventId: `${n.id}:${paid[0]?.id ?? "completed"}`, ref: n.id, status: "succeeded",
      // Money in another currency is not the money that was asked for: the core then holds the order for staff.
      amountCents: (n.currency ?? "").toUpperCase() === (process.env.HITPAY_CURRENCY ?? "MYR").trim().toUpperCase() ? toCents(n.amount) : -1,
      feeCents: paid.reduce((sum, p) => sum + (Number.isFinite(Number(p.fees)) ? toCents(p.fees) : 0), 0),
      chargeId: paid[0]?.id,
    };
    return evt;
  },
  /** A refund names the payment itself, which the completed notification told us. */
  async refund(_ref, amountCents, chargeId) {
    if (!chargeId) throw new Error("HitPay refund needs the payment id from the completed notification");
    const r = await call("/refund", { amount: Number(money(amountCents)), payment_id: chargeId });
    if (r.status !== "succeeded") throw new Error(`HitPay refund not accepted: ${String(r.status)}`);
  },
};
