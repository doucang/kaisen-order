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
  /** The provider's id for the money that moved, when a refund must name it rather than the bill. */
  chargeId?: string;
}

/**
 * The only surface the ordering core knows about a payment company.
 * Adding HitPay, Billplz or a bank means writing one of these; orders do not change.
 */
export interface PaymentProvider {
  name: string;
  createCharge(req: ChargeRequest): Promise<{ ref: string; payUrl: string }>;
  /**
   * Verify the signature of a server-to-server notification and parse it. Throws if invalid.
   * Null for a genuine notification that is not about money arriving or failing.
   */
  parseWebhook(rawBody: string, headers: Headers): PaymentEvent | null;
  /** `chargeId` is what the provider's notification called the payment, when it gave one. */
  refund(ref: string, amountCents: number, chargeId?: string | null): Promise<void>;
}
