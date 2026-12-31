import crypto from "node:crypto";
import { CourierError, type CourierProvider, type CourierState, type CourierStatus } from "./provider";

/**
 * Lalamove API v3 (https://developers.lalamove.com).
 * Quoting was checked against the sandbox in December 2026. A quotation is
 * only good for about half a minute, so one is asked for again at booking.
 *
 * LALAMOVE_API_KEY, LALAMOVE_API_SECRET  from the Partner Portal
 * LALAMOVE_ENV=production                 live orders; anything else is the sandbox
 * LALAMOVE_MARKET                         defaults to MY
 */
const conf = () => {
  const key = process.env.LALAMOVE_API_KEY ?? "";
  const secret = process.env.LALAMOVE_API_SECRET ?? "";
  if (!key || !secret) throw new CourierError("unavailable", "Lalamove keys are not set");
  const live = process.env.LALAMOVE_ENV === "production";
  return { key, secret, host: live ? "https://rest.lalamove.com" : "https://rest.sandbox.lalamove.com", market: process.env.LALAMOVE_MARKET ?? "MY" };
};

const STATUS: Record<string, CourierStatus> = {
  ASSIGNING_DRIVER: "assigning", ON_GOING: "on_going", PICKED_UP: "picked_up", COMPLETED: "completed",
  CANCELED: "canceled", REJECTED: "rejected", EXPIRED: "expired",
};
/** Money arrives as a decimal string in the market's currency. */
const cents = (v: unknown) => Math.round(Number(v) * 100);
const e164 = (digits: string) => "+" + digits.replace(/\D/g, "");

async function call<T>(method: "GET" | "POST" | "DELETE", path: string, data?: unknown): Promise<T> {
  const c = conf();
  const body = data === undefined ? "" : JSON.stringify({ data });
  const ts = Date.now().toString();
  const signature = crypto.createHmac("sha256", c.secret).update(`${ts}\r\n${method}\r\n${path}\r\n\r\n${body}`).digest("hex");
  const res = await fetch(c.host + path, {
    method, body: body || undefined, signal: AbortSignal.timeout(15_000),
    headers: {
      "Content-Type": "application/json", Authorization: `hmac ${c.key}:${ts}:${signature}`,
      Market: c.market, "Request-ID": crypto.randomUUID(),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    if (res.status === 402) throw new CourierError("no_credit", text);
    if (/OUT_OF_SERVICE_AREA|ERR_DELIVERY_MISMATCH/.test(text)) throw new CourierError("out_of_area", text);
    if (/CANCELLATION_FORBIDDEN/.test(text)) throw new CourierError("cannot_cancel", text);
    if (/PHONE/.test(text)) throw new CourierError("bad_phone", text);
    throw new CourierError("unavailable", `Lalamove ${res.status}: ${text.slice(0, 300)}`);
  }
  return (text ? JSON.parse(text).data : undefined) as T;
}

interface LlmOrder {
  orderId: string; status: string; driverId?: string; shareLink?: string;
  priceBreakdown?: { total?: string; priorityFee?: string };
}
interface LlmDriver { name?: string; phone?: string; plateNumber?: string }

async function state(o: LlmOrder): Promise<CourierState> {
  let driver: CourierState["driver"] = null;
  if (o.driverId) {
    const d = await call<LlmDriver>("GET", `/v3/orders/${o.orderId}/drivers/${o.driverId}`).catch(() => null);
    if (d) driver = { name: d.name ?? "", phone: d.phone ?? "", plate: d.plateNumber ?? "" };
  }
  return {
    ref: o.orderId, status: STATUS[o.status] ?? "assigning", shareLink: o.shareLink, driver,
    // Lalamove's total includes the tip (priority fee); the tip is kept apart on our side.
    feeCents: o.priceBreakdown?.total != null ? cents(o.priceBreakdown.total) - (Number(o.priceBreakdown.priorityFee) > 0 ? cents(o.priceBreakdown.priorityFee) : 0) : undefined,
  };
}

export const lalamove: CourierProvider = {
  name: "lalamove",
  async quote(req) {
    // Lalamove refuses an empty address. A customer who only dropped a pin has not typed one yet; the pin is what counts.
    const stop = (p: { lat: number; lng: number; address: string }) => ({ coordinates: { lat: String(p.lat), lng: String(p.lng) }, address: p.address.trim() || "Pinned location" });
    const q = await call<{
      quotationId: string; expiresAt: string; stops: { stopId: string }[];
      priceBreakdown: { total: string }; distance: { value: string; unit: string };
    }>("POST", "/v3/quotations", {
      serviceType: req.serviceType, language: "en_MY",
      stops: [stop(req.from), stop(req.to)],
      ...(req.specialRequests?.length ? { specialRequests: req.specialRequests } : {}),
      // Lalamove takes a pick-up time only when it is in the future.
      ...(req.scheduleAt && req.scheduleAt.getTime() > Date.now() + 10 * 60_000 ? { scheduleAt: req.scheduleAt.toISOString() } : {}),
    });
    const distance = Number(q.distance.value) * (q.distance.unit === "km" ? 1000 : 1);
    return {
      quotationId: q.quotationId, feeCents: cents(q.priceBreakdown.total), distanceM: Math.round(distance),
      expiresAt: new Date(q.expiresAt), stopIds: { from: q.stops[0].stopId, to: q.stops[1].stopId },
    };
  },
  async book(req) {
    const o = await call<LlmOrder>("POST", "/v3/orders", {
      quotationId: req.quote.quotationId,
      sender: { stopId: req.quote.stopIds.from, name: req.sender.name, phone: e164(req.sender.phone) },
      recipients: [{ stopId: req.quote.stopIds.to, name: req.recipient.name, phone: e164(req.recipient.phone), remarks: req.recipient.remarks.slice(0, 1500) }],
      // The driver photographs the hand-over, which settles "I never got it".
      isPODEnabled: true,
      metadata: { orderCode: req.orderCode },
    });
    return state(o);
  },
  async get(ref) {
    return state(await call<LlmOrder>("GET", `/v3/orders/${ref}`));
  },
  async cancel(ref) {
    await call("DELETE", `/v3/orders/${ref}`);
  },
  async addTip(ref, tipCents) {
    await call("POST", `/v3/orders/${ref}/priority-fee`, { priorityFee: (tipCents / 100).toFixed(1) });
  },
  /**
   * A notification only tells us which order to look at. The state itself is
   * then read back from Lalamove, so a forged notification can do no more
   * than trigger a refresh.
   */
  async parseWebhook(rawBody) {
    if (!rawBody.trim()) return null; // the ping sent when the address is registered
    let body: { apiKey?: string; data?: { order?: { orderId?: string } } };
    try {
      body = JSON.parse(rawBody);
    } catch {
      return null;
    }
    if (body.apiKey && body.apiKey !== conf().key) throw new Error("bad_key");
    const ref = body.data?.order?.orderId;
    return ref ? lalamove.get!(ref) : null;
  },
};
