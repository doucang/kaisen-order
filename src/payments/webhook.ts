import type { DB } from "@/db/client";
import { handlePaymentEvent } from "@/core/orders";
import { getProvider } from "./index";

export function activeProviderName(): string {
  return process.env.PAYMENT_PROVIDER ?? "mock";
}
export const isTestMode = () => activeProviderName() === "mock";

/**
 * Entry point for provider notifications. Only the provider the site is
 * configured for is accepted, and only with a valid signature.
 */
export async function processWebhook(db: DB, providerName: string, rawBody: string, headers: Headers): Promise<{ http: number; result: string }> {
  if (providerName !== activeProviderName()) return { http: 404, result: "unknown_provider" };
  let evt;
  try {
    evt = getProvider(providerName).parseWebhook(rawBody, headers);
  } catch {
    return { http: 401, result: "bad_signature" };
  }
  if (!evt) return { http: 200, result: "ignored" };
  return { http: 200, result: await handlePaymentEvent(db, providerName, evt) };
}
