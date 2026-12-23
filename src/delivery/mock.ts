import crypto from "node:crypto";
import type { CourierProvider, CourierState, Quote } from "./provider";

const secret = () => process.env.MOCK_PAYMENT_SECRET ?? "dev-only-mock-secret";
export const signMockCourier = (body: string) => crypto.createHmac("sha256", secret()).update("courier:" + body).digest("hex");

/** Straight-line distance in metres. */
export function haversineM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

/**
 * Stand-in courier used until a Lalamove account exists. Prices follow the
 * distance so the checkout behaves like the real thing; no driver is sent.
 * Driver progress is played by hand from /delivery/mock/<ref>, which sends
 * signed notifications through the same code path as a real courier.
 */
export const mockCourier: CourierProvider = {
  name: "mock",
  async quote(req) {
    // Roads are longer than the straight line.
    const distanceM = Math.round(haversineM(req.from, req.to) * 1.3);
    const car = req.serviceType !== "MOTORCYCLE";
    const fee = (car ? 900 : 500) + Math.ceil(distanceM / 1000) * (car ? 120 : 80);
    const quote: Quote = {
      quotationId: "mq_" + crypto.randomBytes(8).toString("hex"), feeCents: Math.ceil(fee / 10) * 10, distanceM,
      expiresAt: new Date(Date.now() + 5 * 60_000), stopIds: { from: "from", to: "to" },
    };
    return quote;
  },
  async book(req) {
    const ref = "mock_" + crypto.randomBytes(10).toString("hex");
    return { ref, status: "assigning", feeCents: req.quote.feeCents, shareLink: `/delivery/mock/${ref}`, driver: null };
  },
  async cancel() {},
  async addTip() {},
  async parseWebhook(rawBody, headers) {
    const given = headers.get("x-mock-signature") ?? "";
    const want = signMockCourier(rawBody);
    if (given.length !== want.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(want))) throw new Error("bad_signature");
    return JSON.parse(rawBody) as CourierState;
  },
};
