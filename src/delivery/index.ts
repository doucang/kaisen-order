import type { CourierProvider } from "./provider";
import { lalamove } from "./lalamove";
import { mockCourier } from "./mock";

const providers: Record<string, CourierProvider> = { mock: mockCourier, lalamove };

/** DELIVERY_PROVIDER=lalamove once the keys are in place. Until then the stand-in is used. */
export const activeCourierName = () => process.env.DELIVERY_PROVIDER ?? "mock";
export const isCourierTest = () => activeCourierName() === "mock";
/** mock: the stand-in. sandbox: the courier's own test system, no real driver or money. live: real drivers, real money. */
export const courierMode = (): "mock" | "sandbox" | "live" =>
  isCourierTest() ? "mock" : process.env.LALAMOVE_ENV === "production" ? "live" : "sandbox";

export function getCourier(name = activeCourierName()): CourierProvider {
  const p = providers[name];
  if (!p) throw new Error(`Unknown delivery provider: ${name}`);
  return p;
}
