import type { PaymentProvider } from "./provider";
import { mockProvider } from "./mock";
import { hitpayProvider } from "./hitpay";

const providers: Record<string, PaymentProvider> = { mock: mockProvider, hitpay: hitpayProvider };

export function getProvider(name = process.env.PAYMENT_PROVIDER ?? "mock"): PaymentProvider {
  const p = providers[name];
  if (!p) throw new Error(`Unknown payment provider: ${name}`);
  return p;
}
