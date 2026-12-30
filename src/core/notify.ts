import { and, asc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import type { DB } from "@/db/client";
import { notices, orderItems, pushSubs, staff, stores } from "@/db/schema";
import { fmtDate } from "@/i18n";
import { formatMoney } from "./money";
import { vapid, webPushSender, type PushSender } from "./push";

type Conn = Pick<DB, "select" | "insert">;

export interface NewNotice {
  storeId: number; kind: string; title: string; body?: string; url?: string;
  orderId?: number | null; dedupe?: string; audience?: "all" | "owner";
}

/**
 * Leave a message for staff. Call it inside the transaction that records the
 * event, so the message exists exactly when the event does; it is pushed to
 * their phones afterwards (see dispatchNotices).
 */
export async function notify(tx: Conn, n: NewNotice) {
  await tx.insert(notices).values({
    storeId: n.storeId, kind: n.kind, title: n.title.slice(0, 120), body: (n.body ?? "").slice(0, 300),
    url: n.url ?? "/admin", orderId: n.orderId ?? null, dedupe: n.dedupe ?? null, audience: n.audience ?? "all",
  }).onConflictDoNothing();
}

interface OrderLike {
  id: number; storeId: number; code: string; fulfil: string; fulfilDate: string; slot: string;
  totalCents: number; customerName: string;
}

/** "新订单 K0012 · RM98" with when, who and what, short enough for a lock screen. */
export async function notifyOrder(tx: Conn, o: OrderLike, kind: "paid" | "cash_pending" | "qr_claimed" | "refund_due" | "extra_payment" | "amount_mismatch") {
  const [store] = await tx.select({ settings: stores.settings }).from(stores).where(eq(stores.id, o.storeId));
  const items = await tx.select({ nameZh: orderItems.nameZh, qty: orderItems.qty }).from(orderItems).where(eq(orderItems.orderId, o.id)).orderBy(asc(orderItems.id));
  const money = formatMoney(o.totalCents, store?.settings.currency);
  const when = `${o.fulfil === "delivery" ? "配送" : "自取"} ${fmtDate("zh", o.fulfilDate)} ${o.slot}`;
  const what = items.slice(0, 3).map((i) => `${i.nameZh}×${i.qty}`).join("、") + (items.length > 3 ? " 等" : "");
  const title = {
    paid: `新订单 ${o.code} · ${money}`,
    cash_pending: `现金单 ${o.code} 等你确认 · ${money}`,
    qr_claimed: `${o.code} 客人说已扫码付款 ${money}，请核对到账`,
    refund_due: `${o.code} 要退款：付款时已经订完`,
    extra_payment: `${o.code} 多收了一笔钱，请退款`,
    amount_mismatch: `${o.code} 收到的金额和账单对不上`,
  }[kind];
  await notify(tx, {
    storeId: o.storeId, kind: "order_" + kind, title, body: `${when} · ${o.customerName}\n${what}`,
    url: `/admin?q=${o.code}`, orderId: o.id, dedupe: `${kind}:${o.id}`,
  });
}

// ---- sending ----

/** Called after an event has been committed, so its message goes out at once rather than on the next round. */
let kick: (() => void) | null = null;
export const onNoticeAdded = (fn: (() => void) | null) => { kick = fn; };
export const noticeAdded = () => { kick?.(); };

/** A message nobody has been told about after this long is no longer news. */
const FRESH_MS = 6 * 3600_000;
const MAX_TRIES = 4;

let chain: Promise<unknown> = Promise.resolve();

/** Push every waiting message to the devices that asked for them. One round at a time. */
export function dispatchNotices(db: DB, send: PushSender = webPushSender, now = new Date()): Promise<number> {
  const run = chain.then(() => dispatch(db, send, now));
  chain = run.catch(() => undefined);
  return run;
}

async function dispatch(db: DB, send: PushSender, now: Date): Promise<number> {
  const due = await db.select().from(notices)
    .where(and(isNull(notices.sentAt), gt(notices.createdAt, new Date(now.getTime() - FRESH_MS)))).orderBy(asc(notices.id)).limit(30);
  if (!due.length) return 0;
  let delivered = 0;
  let keys: Awaited<ReturnType<typeof vapid>> | null = null;
  for (const n of due) {
    const subs = await db.select({ id: pushSubs.id, endpoint: pushSubs.endpoint, p256dh: pushSubs.p256dh, auth: pushSubs.auth })
      .from(pushSubs).innerJoin(staff, eq(staff.id, pushSubs.staffId))
      .where(and(eq(pushSubs.storeId, n.storeId), eq(staff.active, true), n.audience === "owner" ? eq(staff.role, "owner") : ne(staff.role, "driver")));
    let ok = 0, failed = 0;
    if (subs.length) {
      keys ??= await vapid(db);
      const payload = JSON.stringify({ title: n.title, body: n.body, url: n.url, tag: `n${n.id}` });
      const results = await Promise.all(subs.map((s) => send(s, payload, keys!).catch((): "failed" => "failed")));
      for (const [i, r] of results.entries()) {
        if (r === "ok") { ok++; await db.update(pushSubs).set({ lastOkAt: now, fails: 0 }).where(eq(pushSubs.id, subs[i].id)); }
        else if (r === "gone") await db.delete(pushSubs).where(eq(pushSubs.id, subs[i].id));
        else { failed++; await db.update(pushSubs).set({ fails: sql`${pushSubs.fails} + 1` }).where(eq(pushSubs.id, subs[i].id)); }
      }
    }
    // Devices exist but none could be reached (no network, a push service down): try again next round, a few times.
    const again = ok === 0 && failed > 0 && n.tries + 1 < MAX_TRIES;
    await db.update(notices).set({ tries: n.tries + 1, sentTo: ok, sentAt: again ? null : now }).where(eq(notices.id, n.id));
    if (ok) delivered++;
  }
  return delivered;
}
