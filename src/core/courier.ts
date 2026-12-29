import { getCourier } from "@/delivery";
import { CourierError, type CourierProvider, type Quote } from "@/delivery/provider";
import { OrderError, type DeliveryConf, type Lang, type StoreSettings } from "./types";

/** Vehicles offered to staff. The keys are the courier's own. */
export const VEHICLES = ["MOTORCYCLE", "CAR"] as const;
/** Kuala Lumpur city centre, used until a store sets where its drivers collect. */
const KL = { lat: 3.139, lng: 101.6869 };

/** A store's delivery set-up with the defaults filled in. */
export function deliveryConf(s: StoreSettings): DeliveryConf {
  const d = s.delivery ?? {};
  const at = s.mapCenter ?? KL;
  return {
    pricing: d.pricing ?? "quote",
    pickup: { lat: at.lat, lng: at.lng, address: "", name: "", phone: s.whatsapp, ...d.pickup },
    maxKm: d.maxKm ?? 20,
    serviceType: d.serviceType ?? "MOTORCYCLE",
    thermalBag: d.thermalBag ?? false,
  };
}

/** Turn a courier failure into something the customer or staff can be told. */
export function courierProblem(e: unknown): OrderError {
  if (e instanceof OrderError) return e;
  if (e instanceof CourierError) {
    if (e.code === "out_of_area") return new OrderError("out_of_area");
    if (e.code === "no_credit") return new OrderError("courier_no_credit");
    if (e.code === "cannot_cancel") return new OrderError("courier_cannot_cancel");
    if (e.code === "bad_phone") return new OrderError("courier_bad_phone");
  }
  console.error("courier call failed", e);
  return new OrderError("courier_unavailable");
}

/**
 * Recent prices, so the fee a customer was shown is the fee they are charged a
 * moment later. Kept for a few minutes whatever the courier's own quotation
 * says: Lalamove's is spent after half a minute, but only booking needs a
 * live one, and booking always asks again.
 */
const recent = new Map<string, { quote: Quote; until: number }>();
const KEEP_MS = 5 * 60_000;
/** Extras a motorcycle can carry that a car cannot be asked for. */
const extras = (conf: DeliveryConf, serviceType: string) => (conf.thermalBag && serviceType === "MOTORCYCLE" ? ["THERMAL_BAG_1"] : []);

/**
 * Ask the courier what a delivery from the store to this point costs.
 * Refuses addresses beyond the store's own limit: sashimi should not sit on
 * a motorbike for an hour.
 *
 * A price asked a few minutes ago is reused unless `fresh` is set. Booking
 * needs a fresh one, because the courier's quotation is spent when used.
 */
export async function quoteDelivery(
  s: StoreSettings, to: { lat: number; lng: number; address: string },
  opts: { serviceType?: string; lang?: Lang; fresh?: boolean } = {}, courier?: CourierProvider,
): Promise<Quote> {
  const conf = deliveryConf(s);
  const serviceType = opts.serviceType ?? conf.serviceType;
  // A courier handed in by the caller (tests) is always asked directly.
  const cache = !courier && !opts.fresh;
  const using = courier ?? getCourier();
  const specialRequests = extras(conf, serviceType);
  // The courier needs a street address for the pick-up; without one it refuses every price.
  if (using.name !== "mock" && !conf.pickup.address.trim()) throw new OrderError("courier_unavailable", { why: "no_pickup_address" });
  const key = [using.name, serviceType, specialRequests.join("+"), conf.pickup.lat.toFixed(5), conf.pickup.lng.toFixed(5), to.lat.toFixed(5), to.lng.toFixed(5)].join("|");
  const kept = cache ? recent.get(key) : undefined;
  let quote = kept && kept.until > Date.now() ? kept.quote : undefined;
  if (!quote) {
    try {
      quote = await quoteTwice(using, { from: conf.pickup, to, serviceType, specialRequests, lang: opts.lang ?? "zh" });
    } catch (e) {
      throw courierProblem(e);
    }
    if (!courier) {
      if (recent.size > 500) recent.clear();
      recent.set(key, { quote, until: Date.now() + KEEP_MS });
    }
  }
  if (quote.distanceM > conf.maxKm * 1000) throw new OrderError("too_far", { maxKm: conf.maxKm, km: Math.round(quote.distanceM / 100) / 10 });
  return quote;
}

/** One more try for a price when the courier did not answer properly; asking for a price costs nothing. */
async function quoteTwice(using: CourierProvider, req: Parameters<CourierProvider["quote"]>[0]): Promise<Quote> {
  try {
    return await using.quote(req);
  } catch (e) {
    if (e instanceof CourierError && e.code !== "unavailable") throw e;
    console.warn("courier price failed, asking once more:", e instanceof Error ? e.message : e);
    await new Promise((r) => setTimeout(r, 700));
    return using.quote(req);
  }
}

/** What the customer pays for delivery, given the courier's price. */
export function customerFee(s: StoreSettings, courierFeeCents: number, subtotalCents: number): number {
  if (s.freeDeliveryMinCents != null && subtotalCents >= s.freeDeliveryMinCents) return 0;
  return courierFeeCents;
}
