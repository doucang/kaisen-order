import type { PaymentProvider } from "./provider";
import { mockProvider } from "./mock";

const providers: Record<string, PaymentProvider> = { mock: mockProvider };

export function getProvider(name = process.env.PAYMENT_PROVIDER ?? "mock"): PaymentProvider {
  const p = providers[name];
  if (!p) throw new Error(`Unknown payment provider: ${name}`);
  return p;
}
