import { and, asc, desc, eq, gte, ilike, inArray, like, lt, or, sql } from "drizzle-orm";
import type { DB } from "@/db/client";
import { auditLog, customers, deliveries, orderItems, orders, payments, staff, type OrderStatus } from "@/db/schema";
import { PREP_STATUSES, type Order } from "./orders";
import { localDayRange } from "./time";

export type OrderItem = typeof orderItems.$inferSelect;
export interface OrderView extends Order {
  items: OrderItem[];
  /** Money received less money returned. */
  paidCents: number;
  refundedCents: number;
  /** Still to collect. A refund never turns into a debt. */
  owedCents: number;
  /** A QR order whose customer says the money has been sent; staff have not confirmed it yet. */
  qrClaimed: boolean;
  /** The payment screenshot sent with a QR payment, if any. Staff only. */
  qrReceipt: string | null;
  /** "Paid" on the simulated payment page: no money was taken. */
  mockPaid: boolean;
  noShowCount: number;
  /** The newest courier booking, if a driver was ever called. */
  courier: typeof deliveries.$inferSelect | null;
}

export const OPEN_STATUSES: OrderStatus[] = ["pending_confirm", "pending_payment", "confirmed", "ready", "out_for_delivery", "refund_due"];

async function hydrate(db: DB, rows: Order[]): Promise<OrderView[]> {
  if (!rows.length) return [];
  const ids = rows.map((o) => o.id);
  const items = await db.select().from(orderItems).where(inArray(orderItems.orderId, ids)).orderBy(asc(orderItems.id));
  const paid = await db.select({ orderId: payments.orderId, kind: payments.kind, n: sql<number>`sum(${payments.amountCents})::int` })
    .from(payments).where(and(inArray(payments.orderId, ids), eq(payments.status, "succeeded"))).groupBy(payments.orderId, payments.kind);
  const custIds = [...new Set(rows.map((o) => o.customerId).filter((x): x is number => x != null))];
  const cust = custIds.length
    ? await db.select({ id: customers.id, n: customers.noShowCount }).from(customers).where(inArray(customers.id, custIds)) : [];
  const qrs = await db.select({ orderId: payments.orderId, status: payments.status, receipt: payments.receipt }).from(payments)
    .where(and(inArray(payments.orderId, ids), eq(payments.method, "qr"), eq(payments.kind, "charge"), inArray(payments.status, ["pending", "succeeded"])));
  const claimed = new Set(qrs.filter((c) => c.status === "pending").map((c) => c.orderId));
  const receipts = new Map(qrs.filter((c) => c.receipt).map((c) => [c.orderId, c.receipt!]));
  const mocks = await db.select({ orderId: payments.orderId }).from(payments)
    .where(and(inArray(payments.orderId, ids), eq(payments.kind, "charge"), eq(payments.provider, "mock"), eq(payments.status, "succeeded")));
  const mock = new Set(mocks.map((c) => c.orderId));
  const sum = (orderId: number, kind: "charge" | "refund") => paid.find((p) => p.orderId === orderId && p.kind === kind)?.n ?? 0;
  const noShow = new Map(cust.map((c) => [c.id, c.n]));
  const booked = await db.select().from(deliveries).where(inArray(deliveries.orderId, ids)).orderBy(asc(deliveries.id));
  const courier = new Map(booked.map((d) => [d.orderId, d]));
  return rows.map((o) => {
    const charged = sum(o.id, "charge");
    const refunded = -sum(o.id, "refund");
    return {
      ...o, items: items.filter((i) => i.orderId === o.id),
      paidCents: charged - refunded, refundedCents: refunded, owedCents: Math.max(o.totalCents - charged, 0), qrClaimed: claimed.has(o.id), qrReceipt: receipts.get(o.id) ?? null, mockPaid: mock.has(o.id),
      noShowCount: o.customerId ? noShow.get(o.customerId) ?? 0 : 0, courier: courier.get(o.id) ?? null,
    };
  });
}

export async function listOrders(db: DB, storeId: number, f: { ids?: number[]; unrefunded?: boolean; statuses?: OrderStatus[]; fulfilDate?: string; fulfil?: "delivery" | "pickup"; slot?: string; search?: string; limit?: number }): Promise<OrderView[]> {
  const conds = [eq(orders.storeId, storeId)];
  if (f.ids) conds.push(inArray(orders.id, f.ids.length ? f.ids : [-1]));
  // Cancelled orders that still hold the customer's money.
  if (f.unrefunded) conds.push(sql`${orders.status} = 'cancelled' and (select coalesce(sum(p.amount_cents), 0) from payments p where p.order_id = ${orders.id} and p.status = 'succeeded') > 0`);
  if (f.slot) conds.push(eq(orders.slot, f.slot));
  if (f.search?.trim()) {
    // Order code, customer name, or any run of digits from the phone number.
    // Only text that looks like a phone number is tried as one: the digits of an order code such as K0012 would
    // otherwise match every phone starting 012.
    const q = f.search.trim().replace(/[%_\\]/g, "");
    const typed = /^[\d\s+()-]+$/.test(q) ? q.replace(/\D/g, "") : "";
    const digits = typed.length >= 3 ? typed.replace(/^0/, "") : "";
    conds.push(or(
      ilike(orders.code, `%${q}%`), ilike(orders.customerName, `%${q}%`),
      digits ? like(orders.customerPhone, `%${digits}%`) : sql`false`,
    )!);
  }
  if (f.statuses) conds.push(inArray(orders.status, f.statuses));
  if (f.fulfilDate) conds.push(eq(orders.fulfilDate, f.fulfilDate));
  if (f.fulfil) conds.push(eq(orders.fulfil, f.fulfil));
  const rows = await db.select().from(orders).where(and(...conds))
    .orderBy(asc(orders.fulfilDate), asc(orders.slot), desc(orders.id)).limit(f.limit ?? 200);
  return hydrate(db, rows);
}

export async function getOrderByToken(db: DB, storeId: number, token: string): Promise<(OrderView & { payUrl: string | null }) | undefined> {
  const [o] = await db.select().from(orders).where(and(eq(orders.storeId, storeId), eq(orders.token, token)));
  if (!o) return undefined;
  const [view] = await hydrate(db, [o]);
  const [pending] = await db.select({ payUrl: payments.payUrl }).from(payments)
    .where(and(eq(payments.orderId, o.id), eq(payments.status, "pending"), eq(payments.kind, "charge")));
  return { ...view, payUrl: pending?.payUrl ?? null };
}

export interface PrepRow { productId: number; nameZh: string; nameEn: string; confirmed: number; unconfirmed: number; bySlot: Record<string, number> }

/** What the kitchen must prepare for one day: totals per product, split by time slot. */
export async function prepList(db: DB, storeId: number, date: string): Promise<PrepRow[]> {
  const rows = await db.select({
    productId: orderItems.productId, nameZh: orderItems.nameZh, nameEn: orderItems.nameEn,
    slot: orders.slot, fulfil: orders.fulfil, status: orders.status, qty: sql<number>`sum(${orderItems.qty})::int`,
  }).from(orderItems).innerJoin(orders, eq(orders.id, orderItems.orderId))
    .where(and(eq(orders.storeId, storeId), eq(orders.fulfilDate, date), inArray(orders.status, [...PREP_STATUSES, "pending_confirm"])))
    .groupBy(orderItems.productId, orderItems.nameZh, orderItems.nameEn, orders.slot, orders.fulfil, orders.status);
  const out = new Map<number, PrepRow>();
  for (const r of rows) {
    const row = out.get(r.productId) ?? { productId: r.productId, nameZh: r.nameZh, nameEn: r.nameEn, confirmed: 0, unconfirmed: 0, bySlot: {} };
    if (r.status === "pending_confirm") row.unconfirmed += r.qty;
    else {
      row.confirmed += r.qty;
      const key = `${r.fulfil}|${r.slot}`;
      row.bySlot[key] = (row.bySlot[key] ?? 0) + r.qty;
    }
    out.set(r.productId, row);
  }
  return [...out.values()].sort((a, b) => a.productId - b.productId);
}

export interface DayClose {
  onlineCents: number; onlineFeeCents: number; cashCents: number;
  /** Paid into the store's bank account by QR and confirmed by staff; and sent back from it. */
  qrCents: number; refundQrCents: number;
  refundOnlineCents: number; refundCashCents: number; refundCreditCents: number;
  cashRows: { orderCode: string; amountCents: number; staffName: string | null; at: Date; kind: string }[];
  countedCents: number | null;
  /** Courier trips called on this day: what they cost, against the delivery fees those orders paid. */
  deliveryFeesCents: number; courierCostCents: number;
  courierRows: { orderCode: string; feeCents: number; costCents: number; trips: number }[];
}

/** Money received and returned on one store-local day, by route. */
export async function dayClose(db: DB, storeId: number, date: string, timeZone: string): Promise<DayClose> {
  const [from, to] = localDayRange(date, timeZone);
  const rows = await db.select({
    kind: payments.kind, method: payments.method, amountCents: payments.amountCents, feeCents: payments.feeCents,
    at: payments.settledAt, orderCode: orders.code, staffName: staff.name,
  }).from(payments).innerJoin(orders, eq(orders.id, payments.orderId)).leftJoin(staff, eq(staff.id, payments.staffId))
    .where(and(eq(payments.storeId, storeId), eq(payments.status, "succeeded"), gte(payments.settledAt, from), lt(payments.settledAt, to)))
    .orderBy(asc(payments.settledAt));
  const d: DayClose = { onlineCents: 0, onlineFeeCents: 0, cashCents: 0, qrCents: 0, refundQrCents: 0, refundOnlineCents: 0, refundCashCents: 0, refundCreditCents: 0, cashRows: [], countedCents: null, deliveryFeesCents: 0, courierCostCents: 0, courierRows: [] };
  for (const r of rows) {
    if (r.kind === "charge" && r.method === "online") { d.onlineCents += r.amountCents; d.onlineFeeCents += r.feeCents; }
    else if (r.kind === "charge" && r.method === "qr") d.qrCents += r.amountCents;
    else if (r.kind === "charge") d.cashCents += r.amountCents;
    else if (r.method === "qr") d.refundQrCents += -r.amountCents;
    else if (r.method === "online") d.refundOnlineCents += -r.amountCents;
    else if (r.method === "cash") d.refundCashCents += -r.amountCents;
    else d.refundCreditCents += -r.amountCents;
    if (r.method === "cash") d.cashRows.push({ orderCode: r.orderCode, amountCents: r.amountCents, staffName: r.staffName, at: r.at!, kind: r.kind });
  }
  // Courier trips are counted on the day they were called, which is the day the courier's wallet was charged.
  // A call that was cancelled before the driver collected costs nothing, so only trips that ran count.
  const ran = sql`${deliveries.status} in ('on_going','picked_up','completed','returned')`;
  const trips = await db.select({
    orderCode: orders.code, feeCents: orders.deliveryFeeCents,
    costCents: sql<number>`coalesce(sum(${deliveries.feeCents} + ${deliveries.tipCents}) filter (where ${ran}), 0)::int`,
    trips: sql<number>`(count(*) filter (where ${ran}))::int`,
  }).from(deliveries).innerJoin(orders, eq(orders.id, deliveries.orderId))
    .where(and(eq(deliveries.storeId, storeId), gte(deliveries.createdAt, from), lt(deliveries.createdAt, to)))
    .groupBy(orders.id, orders.code, orders.deliveryFeeCents).orderBy(asc(orders.id));
  for (const t of trips) {
    if (!t.trips) continue;
    d.deliveryFeesCents += t.feeCents; d.courierCostCents += t.costCents;
    d.courierRows.push(t);
  }
  const [count] = await db.select().from(auditLog)
    .where(and(eq(auditLog.storeId, storeId), eq(auditLog.action, "cash_count"), sql`${auditLog.detail}->>'date' = ${date}`))
    .orderBy(desc(auditLog.id)).limit(1);
  if (count) d.countedCents = Number((count.detail as { countedCents: number }).countedCents);
  return d;
}

export async function recordCashCount(db: DB, storeId: number, staffId: number, date: string, countedCents: number) {
  await db.insert(auditLog).values({ storeId, staffId, action: "cash_count", detail: { date, countedCents } });
}
