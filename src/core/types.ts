export type Lang = "zh" | "en";

export interface Zone {
  id: string;
  nameZh: string;
  nameEn: string;
  postcodes: string[]; // exact postcodes or prefixes ending with "*"
  feeCents: number;
}

export interface DeliveryConf {
  /** quote: the customer pays the courier's price for their address. zones: a fixed fee per postcode zone. */
  pricing: "quote" | "zones";
  /** Where the driver collects. */
  pickup: { lat: number; lng: number; address: string; name: string; phone: string };
  /** Refuse addresses further than this by road. 0: no limit of our own, whatever the courier will take. */
  maxKm: number;
  /** The courier's vehicle key used unless staff pick another. */
  serviceType: string;
  /** Ask for a rider with an insulated bag when the vehicle is a motorcycle. */
  thermalBag: boolean;
}

export interface StoreSettings {
  timezone: string; // IANA, e.g. Asia/Kuala_Lumpur
  currency: string; // display prefix, e.g. RM
  // Same-day ordering
  openTime: string; // "11:00"
  closeTime: string; // "20:00"
  sameDayLeadMin: number;
  sameDayPaused: boolean;
  // Time slots offered per fulfilment type and how many orders each takes per day
  pickupSlots: string[];
  deliverySlots: string[];
  pickupSlotCapacity: number;
  deliverySlotCapacity: number;
  // Delivery
  zones: Zone[];
  deliveryMinCents: number;
  freeDeliveryMinCents: number | null;
  cashDeliveryCapCents: number;
  /** Courier delivery. Absent on stores created before it existed: see deliveryConf(). */
  delivery?: Partial<DeliveryConf>;
  /**
   * Pay by scanning the store's own bank QR (a DuitNow stand). The bank does not tell the site that money
   * arrived, so staff check their banking app and confirm each order by hand. While on, it replaces the payment page.
   */
  payQr?: { on: boolean; image: string; payee: string };
  /** Cash is off unless a store turns it on (a counter in a physical shop, later). */
  acceptCash?: boolean;
  // Online payment hold
  holdMinutes: number;
  noticeZh: string;
  noticeEn: string;
  whatsapp: string; // store contact number, digits only with country code
  // Storefront pictures shown above the menu
  heroImage?: string;
  /** Roughly where the store is; address search prefers places near it. */
  mapCenter?: { lat: number; lng: number };
  gallery?: string[];
}

export interface OptionChoice { id: string; nameZh: string; nameEn: string; priceCents: number }
export interface OptionGroup {
  id: string; nameZh: string; nameEn: string;
  required: boolean; multi: boolean; choices: OptionChoice[];
}
export interface ChosenOption { groupId: string; choiceId: string; nameZh: string; nameEn: string; priceCents: number }

export class OrderError extends Error {
  constructor(public code: string, public detail: Record<string, unknown> = {}) {
    super(code);
  }
}
