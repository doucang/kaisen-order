import crypto from "node:crypto";
import type { PaymentProvider, PaymentEvent } from "./provider";

const secret = () => process.env.MOCK_PAYMENT_SECRET ?? "dev-only-mock-secret";

export function signMock(body: string): string {
  return crypto.createHmac("sha256", secret()).update(body).digest("hex");
}

/**
 * Test-mode provider. It behaves like a real one: the customer is sent to a
 * payment page, and the order is only marked paid when a signed notification
 * reaches the webhook. No money moves.
 */
export const mockProvider: PaymentProvider = {
  name: "mock",
  async createCharge() {
    const ref = "mock_" + crypto.randomBytes(12).toString("hex");
    return { ref, payUrl: `/pay/mock/${ref}` };
  },
  parseWebhook(rawBody, headers) {
    const given = headers.get("x-mock-signature") ?? "";
    const want = signMock(rawBody);
    if (given.length !== want.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(want))) {
      throw new Error("bad_signature");
    }
    return JSON.parse(rawBody) as PaymentEvent;
  },
  async refund() {},
};
