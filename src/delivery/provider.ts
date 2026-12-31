import type { Lang } from "@/core/types";

export interface Point { lat: number; lng: number; address: string }

export interface QuoteRequest {
  from: Point;
  to: Point;
  /** The courier's vehicle key, for example MOTORCYCLE or CAR. */
  serviceType: string;
  /** Extras in the courier's own keys, for example THERMAL_BAG_1. */
  specialRequests?: string[];
  /** When the goods should be collected. Left out: as soon as possible. */
  scheduleAt?: Date;
  lang: Lang;
}

export interface Quote {
  quotationId: string;
  feeCents: number;
  distanceM: number;
  expiresAt: Date;
  /** The courier's ids for the two stops; needed to place the order. */
  stopIds: { from: string; to: string };
}

export interface BookRequest {
  quote: Quote;
  sender: { name: string; phone: string };
  recipient: { name: string; phone: string; remarks: string };
  orderCode: string;
}

export type CourierStatus = "assigning" | "on_going" | "picked_up" | "completed" | "canceled" | "rejected" | "expired";

/** What the courier says about one delivery right now. */
export interface CourierState {
  ref: string;
  status: CourierStatus;
  /** The fare without any tip. */
  feeCents?: number;
  shareLink?: string;
  driver?: { name: string; phone: string; plate: string } | null;
}

/**
 * The only surface the ordering core knows about a courier company.
 * Lalamove is one of these; so is the stand-in used before an account exists.
 */
export interface CourierProvider {
  name: string;
  quote(req: QuoteRequest): Promise<Quote>;
  book(req: BookRequest): Promise<CourierState>;
  /** Ask the courier for the current state. Absent when the provider only pushes updates. */
  get?(ref: string): Promise<CourierState>;
  cancel(ref: string): Promise<void>;
  /** Raise the driver's tip to this total, to attract a driver faster. */
  addTip?(ref: string, tipCents: number): Promise<void>;
  /**
   * Read a notification from the courier. Returns the delivery it is about,
   * or null when it is not about one (a wallet notice, a set-up ping).
   * Throws when it cannot be trusted.
   */
  parseWebhook(rawBody: string, headers: Headers, path: string): Promise<CourierState | null>;
}

/** Thrown by providers for failures the staff can act on. */
export class CourierError extends Error {
  constructor(public code: "out_of_area" | "no_credit" | "cannot_cancel" | "bad_phone" | "unavailable", message: string = code) {
    super(message);
  }
}
