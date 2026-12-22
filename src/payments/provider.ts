export interface ChargeRequest {
  orderCode: string;
  amountCents: number;
  customerName: string;
  customerPhone: string;
  /** Where the customer's browser goes after paying. Never trusted as proof of payment. */
  returnUrl: string;
}

export interface PaymentEvent {
  eventId: string;
  ref: string;
  status: "succeeded" | "failed";
  amountCents: number;
  feeCents?: number;
}

/**
 * The only surface the ordering core knows about a payment company.
 * Adding HitPay, Billplz or a bank means writing one of these; orders do not change.
 */
export interface PaymentProvider {
  name: string;
  createCharge(req: ChargeRequest): Promise<{ ref: string; payUrl: string }>;
  /** Verify the signature of a server-to-server notification and parse it. Throws if invalid. */
  parseWebhook(rawBody: string, headers: Headers): PaymentEvent;
  refund(ref: string, amountCents: number): Promise<void>;
}
