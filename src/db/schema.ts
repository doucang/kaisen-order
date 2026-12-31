import {
  pgTable, serial, integer, text, boolean, timestamp, jsonb, uniqueIndex, index, doublePrecision,
} from "drizzle-orm/pg-core";
import type { StoreSettings, OptionGroup, ChosenOption } from "@/core/types";

// Every business record carries store_id, so one deployment serves many stores.

export const stores = pgTable("stores", {
  id: serial("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  nameZh: text("name_zh").notNull(),
  nameEn: text("name_en").notNull(),
  settings: jsonb("settings").$type<StoreSettings>().notNull(),
  // Last order number handed out; raised atomically so two orders never share a code.
  orderSeq: integer("order_seq").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const products = pgTable("products", {
  id: serial("id").primaryKey(),
  storeId: integer("store_id").notNull().references(() => stores.id),
  nameZh: text("name_zh").notNull(),
  nameEn: text("name_en").notNull(),
  descZh: text("desc_zh").notNull().default(""),
  descEn: text("desc_en").notNull().default(""),
  priceCents: integer("price_cents").notNull(),
  image: text("image"),
  category: text("category").notNull().default("main"),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
  // Which entrances sell this product. Dine-in is reserved for the physical store phase.
  sellPreorder: boolean("sell_preorder").notNull().default(false),
  sellSameday: boolean("sell_sameday").notNull().default(false),
  sellDinein: boolean("sell_dinein").notNull().default(false),
  // Units on hand for same-day orders; null means not tracked.
  sameDayStock: integer("same_day_stock"),
  options: jsonb("options").$type<OptionGroup[]>().notNull().default([]),
}, (t) => [index("products_store_idx").on(t.storeId)]);

export const batches = pgTable("batches", {
  id: serial("id").primaryKey(),
  storeId: integer("store_id").notNull().references(() => stores.id),
  nameZh: text("name_zh").notNull(),
  nameEn: text("name_en").notNull(),
  arriveDate: text("arrive_date").notNull(), // YYYY-MM-DD, store local
  cutoffAt: timestamp("cutoff_at", { withTimezone: true }).notNull(),
  fulfilDates: jsonb("fulfil_dates").$type<string[]>().notNull(),
  status: text("status").$type<"open" | "closed">().notNull().default("open"),
}, (t) => [index("batches_store_idx").on(t.storeId)]);

export const batchItems = pgTable("batch_items", {
  id: serial("id").primaryKey(),
  batchId: integer("batch_id").notNull().references(() => batches.id),
  productId: integer("product_id").notNull().references(() => products.id),
  quota: integer("quota").notNull(),
  reserved: integer("reserved").notNull().default(0),
}, (t) => [uniqueIndex("batch_items_uq").on(t.batchId, t.productId)]);

export const customers = pgTable("customers", {
  id: serial("id").primaryKey(),
  storeId: integer("store_id").notNull().references(() => stores.id),
  phone: text("phone").notNull(),
  name: text("name").notNull(),
  noShowCount: integer("no_show_count").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [uniqueIndex("customers_store_phone_uq").on(t.storeId, t.phone)]);

export type OrderStatus =
  | "pending_payment" // online payment started, stock held until hold_expires_at
  | "pending_confirm" // cash order waiting for staff to confirm; holds no stock
  | "confirmed" | "ready" | "out_for_delivery" | "completed"
  | "cancelled" | "expired"
  | "refund_due"; // money arrived after the hold was lost and stock ran out

export const orders = pgTable("orders", {
  id: serial("id").primaryKey(),
  storeId: integer("store_id").notNull().references(() => stores.id),
  code: text("code").notNull(), // short human code shown to customer and staff
  token: text("token").notNull().unique(), // unguessable, used in the order page URL
  channel: text("channel").$type<"preorder" | "sameday" | "dinein" | "counter">().notNull(),
  batchId: integer("batch_id").references(() => batches.id),
  fulfil: text("fulfil").$type<"pickup" | "delivery" | "dinein" | "takeaway">().notNull(),
  fulfilDate: text("fulfil_date").notNull(),
  slot: text("slot").notNull().default(""),
  tableNo: text("table_no"),
  payTiming: text("pay_timing").$type<"prepay" | "postpay">().notNull().default("prepay"),
  payMethod: text("pay_method").$type<"online" | "cash" | "qr">().notNull(),
  customerId: integer("customer_id").references(() => customers.id),
  customerName: text("customer_name").notNull(),
  customerPhone: text("customer_phone").notNull(),
  address: text("address").notNull().default(""),
  postcode: text("postcode").notNull().default(""),
  /** Unit, floor, gate note: what a map pin cannot say. */
  addressDetail: text("address_detail").notNull().default(""),
  /** Where the customer put the pin; the driver navigates here. Null when the address was typed by hand. */
  lat: doublePrecision("lat"),
  lng: doublePrecision("lng"),
  placeId: text("place_id"),
  zoneId: text("zone_id"),
  note: text("note").notNull().default(""),
  lang: text("lang").$type<"zh" | "en">().notNull().default("zh"),
  subtotalCents: integer("subtotal_cents").notNull(),
  deliveryFeeCents: integer("delivery_fee_cents").notNull().default(0),
  totalCents: integer("total_cents").notNull(),
  status: text("status").$type<OrderStatus>().notNull(),
  stockHeld: boolean("stock_held").notNull().default(false),
  holdExpiresAt: timestamp("hold_expires_at", { withTimezone: true }),
  deliveryMethod: text("delivery_method").$type<"own" | "lalamove">(),
  deliveryCostCents: integer("delivery_cost_cents"),
  /** Road distance from the store, as the courier quoted it at checkout. */
  distanceM: integer("distance_m"),
  deliveredPhoto: text("delivered_photo"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  uniqueIndex("orders_store_code_uq").on(t.storeId, t.code),
  index("orders_store_date_idx").on(t.storeId, t.fulfilDate),
]);

export const orderItems = pgTable("order_items", {
  id: serial("id").primaryKey(),
  orderId: integer("order_id").notNull().references(() => orders.id),
  productId: integer("product_id").notNull().references(() => products.id),
  nameZh: text("name_zh").notNull(),
  nameEn: text("name_en").notNull(),
  unitCents: integer("unit_cents").notNull(), // includes chosen options
  qty: integer("qty").notNull(),
  options: jsonb("options").$type<ChosenOption[]>().notNull().default([]),
}, (t) => [index("order_items_order_idx").on(t.orderId)]);

// Money is recorded separately from orders: one order can have several
// payments and refunds (refunds are negative amounts).
export const payments = pgTable("payments", {
  id: serial("id").primaryKey(),
  storeId: integer("store_id").notNull().references(() => stores.id),
  orderId: integer("order_id").notNull().references(() => orders.id),
  kind: text("kind").$type<"charge" | "refund">().notNull().default("charge"),
  method: text("method").$type<"online" | "cash" | "qr" | "counter_qr" | "card" | "credit">().notNull(),
  provider: text("provider"),
  providerRef: text("provider_ref"),
  /** The provider's id for the money that actually moved, where it differs from the bill's id. Refunds name it. */
  providerChargeId: text("provider_charge_id"),
  payUrl: text("pay_url"), // where the customer pays; kept so they can come back to it
  amountCents: integer("amount_cents").notNull(),
  feeCents: integer("fee_cents").notNull().default(0),
  status: text("status").$type<"pending" | "succeeded" | "failed" | "expired">().notNull(),
  reason: text("reason").notNull().default(""),
  /** File name of the payment screenshot a QR payer sent. Kept out of public reach: only staff can open it. */
  receipt: text("receipt"),
  staffId: integer("staff_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  settledAt: timestamp("settled_at", { withTimezone: true }),
}, (t) => [
  index("payments_order_idx").on(t.orderId),
  uniqueIndex("payments_provider_ref_uq").on(t.provider, t.providerRef),
]);

// Each provider notification is stored once; a repeat is ignored.
export const paymentEvents = pgTable("payment_events", {
  id: serial("id").primaryKey(),
  provider: text("provider").notNull(),
  eventId: text("event_id").notNull(),
  payload: jsonb("payload").notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [uniqueIndex("payment_events_uq").on(t.provider, t.eventId)]);

export const staff = pgTable("staff", {
  id: serial("id").primaryKey(),
  storeId: integer("store_id").notNull().references(() => stores.id),
  name: text("name").notNull(),
  role: text("role").$type<"owner" | "staff" | "driver">().notNull(),
  pinHash: text("pin_hash").notNull(),
  active: boolean("active").notNull().default(true),
  // Raised when the PIN changes, so sign-ins made with the old one stop working.
  sessionVer: integer("session_ver").notNull().default(1),
}, (t) => [uniqueIndex("staff_store_name_uq").on(t.storeId, t.name)]);

export const auditLog = pgTable("audit_log", {
  id: serial("id").primaryKey(),
  storeId: integer("store_id").notNull(),
  staffId: integer("staff_id"),
  orderId: integer("order_id"),
  action: text("action").notNull(),
  detail: jsonb("detail").notNull().default({}),
  at: timestamp("at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * One courier booking for an order. An order can have several when a driver
 * cancels and the store books again; the newest row is the current one.
 */
export const deliveries = pgTable("deliveries", {
  id: serial("id").primaryKey(),
  storeId: integer("store_id").notNull().references(() => stores.id),
  orderId: integer("order_id").notNull().references(() => orders.id),
  provider: text("provider").notNull(),
  ref: text("ref").notNull(), // the courier's order id
  // The courier's states, plus "returned": staff recorded that the goods came back to the store.
  status: text("status").$type<"assigning" | "on_going" | "picked_up" | "completed" | "canceled" | "rejected" | "expired" | "returned">().notNull(),
  serviceType: text("service_type").notNull(),
  feeCents: integer("fee_cents").notNull(), // what the courier charges the store
  tipCents: integer("tip_cents").notNull().default(0),
  distanceM: integer("distance_m").notNull().default(0),
  shareLink: text("share_link"),
  driverName: text("driver_name"),
  driverPhone: text("driver_phone"),
  driverPlate: text("driver_plate"),
  staffId: integer("staff_id").references(() => staff.id),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  uniqueIndex("deliveries_provider_ref_uq").on(t.provider, t.ref),
  index("deliveries_order_idx").on(t.orderId),
]);

/** A staff phone or computer that asked to be told about new orders (Web Push). */
export const pushSubs = pgTable("push_subs", {
  id: serial("id").primaryKey(),
  storeId: integer("store_id").notNull().references(() => stores.id),
  staffId: integer("staff_id").notNull().references(() => staff.id),
  endpoint: text("endpoint").notNull().unique(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  /** What the device calls itself, so the owner can tell phones apart. */
  label: text("label").notNull().default(""),
  fails: integer("fails").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  lastOkAt: timestamp("last_ok_at", { withTimezone: true }),
}, (t) => [index("push_subs_store_idx").on(t.storeId)]);

/**
 * Things staff should hear about when nobody has the back office open: a new
 * paid order, a driver who dropped out, an arrival about to close. Written in
 * the same transaction as the event, sent afterwards, so none is lost.
 */
export const notices = pgTable("notices", {
  id: serial("id").primaryKey(),
  storeId: integer("store_id").notNull().references(() => stores.id),
  kind: text("kind").notNull(),
  /** owner: only the owner's devices. */
  audience: text("audience").$type<"all" | "owner">().notNull().default("all"),
  title: text("title").notNull(),
  body: text("body").notNull().default(""),
  url: text("url").notNull().default("/admin"),
  orderId: integer("order_id"),
  /** The same event is only announced once. */
  dedupe: text("dedupe").unique(),
  tries: integer("tries").notNull().default(0),
  /** Devices the push services accepted it for. */
  sentTo: integer("sent_to").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
}, (t) => [index("notices_unsent_idx").on(t.sentAt, t.createdAt)]);

/** Small facts the server keeps for itself: push keys, when the last backup ran. */
export const kv = pgTable("kv", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Wrong PINs, kept so that guessing is slowed down even across restarts. */
export const loginFails = pgTable("login_fails", {
  id: serial("id").primaryKey(),
  at: timestamp("at", { withTimezone: true }).defaultNow().notNull(),
  ip: text("ip").notNull().default(""),
  /** Set when the attempt came from a device that had signed in before. */
  device: text("device"),
}, (t) => [index("login_fails_at_idx").on(t.at)]);
