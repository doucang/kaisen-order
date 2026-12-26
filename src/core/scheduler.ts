import { and, asc, desc, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { getDb, type DB } from "@/db/client";
import { batches, deliveries, loginFails, notices, orders, products, stores } from "@/db/schema";
import { fmtDateTime } from "@/i18n";
import { backupDue, runBackup } from "./backup";
import { syncCouriers } from "./delivery";
import { dispatchNotices, notify, onNoticeAdded } from "./notify";
import { expireHolds } from "./orders";
import type { PushSender } from "./push";
import { hm, localParts, slotEnd, slotStart } from "./time";

const MIN = 60_000;

/**
 * Things that need someone's attention but that nothing announces by itself:
 * a driver not found, a time slot about to start with orders unpacked, an
 * arrival about to close with no next one open. Each is said once.
 */
export async function watch(db: DB, now = new Date()) {
  for (const store of await db.select().from(stores)) {
    const s = store.settings;
    const local = localParts(now, s.timezone);

    const slow = await db.select({ id: deliveries.id, code: orders.code, orderId: orders.id }).from(deliveries)
      .innerJoin(orders, eq(orders.id, deliveries.orderId))
      .where(and(eq(deliveries.storeId, store.id), eq(deliveries.status, "assigning"),
        lt(deliveries.createdAt, new Date(now.getTime() - 10 * MIN)), gt(deliveries.createdAt, new Date(now.getTime() - 180 * MIN))));
    for (const d of slow) {
      await notify(db, {
        storeId: store.id, kind: "courier_slow", title: `${d.code} 等司机超过 10 分钟了`, body: "可以在订单上加一点小费，司机会更愿意接。",
        url: `/admin?q=${d.code}`, orderId: d.orderId, dedupe: `courier_slow:${d.id}`,
      });
    }

    for (const fulfil of ["pickup", "delivery"] as const) {
      for (const slot of fulfil === "pickup" ? s.pickupSlots : s.deliverySlots) {
        if (local.minutes < slotStart(slot) - 30 || local.minutes >= slotEnd(slot)) continue;
        const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(orders).where(and(
          eq(orders.storeId, store.id), eq(orders.fulfilDate, local.date), eq(orders.fulfil, fulfil), eq(orders.slot, slot), eq(orders.status, "confirmed")));
        if (n === 0) continue;
        await notify(db, {
          storeId: store.id, kind: "slot_due", title: `${fulfil === "delivery" ? "配送" : "自取"} ${slot}：还有 ${n} 单没备好`,
          body: "这个时段快到了。备好后在“备货单”里可以整个时段一起标记或叫车。", url: "/admin?tab=prep", dedupe: `slot_due:${store.id}:${local.date}:${fulfil}:${slot}`,
        });
      }
    }

    const open = await db.select().from(batches)
      .where(and(eq(batches.storeId, store.id), eq(batches.status, "open"), gt(batches.cutoffAt, now))).orderBy(asc(batches.cutoffAt));
    if (open.length === 1 && open[0].cutoffAt.getTime() - now.getTime() <= 24 * 60 * MIN) {
      await notify(db, {
        storeId: store.id, audience: "owner", kind: "batch_closing", title: `“${open[0].nameZh}”${fmtDateTime("zh", open[0].cutoffAt, s.timezone)} 截单，还没开下一批`,
        body: "截单后客人就订不了预订单了。在后台“设置”里可以一键照这一批再开一批。", url: "/admin?tab=settings", dedupe: `batch_closing:${open[0].id}`,
      });
    }
    if (open.length === 0 && local.minutes >= hm(s.openTime) && local.minutes < hm(s.closeTime)) {
      // Only a store that has been taking pre-orders is reminded, and only for two weeks after the last arrival closed.
      const [last] = await db.select().from(batches).where(eq(batches.storeId, store.id)).orderBy(desc(batches.cutoffAt)).limit(1);
      const [sells] = await db.select({ id: products.id }).from(products)
        .where(and(eq(products.storeId, store.id), eq(products.active, true), eq(products.sellPreorder, true))).limit(1);
      if (last && sells && now.getTime() - last.cutoffAt.getTime() < 14 * 24 * 60 * MIN) {
        await notify(db, {
          storeId: store.id, audience: "owner", kind: "no_batch", title: "现在没有开放预订的批次",
          body: "客人现在订不了预订单。在后台“设置”里可以一键照上一批再开一批。", url: "/admin?tab=settings", dedupe: `no_batch:${store.id}:${local.date}`,
        });
      }
    }
  }
}

/** Old rows that are only kept for a while. */
async function tidy(db: DB, now: Date) {
  await db.delete(loginFails).where(lt(loginFails.at, new Date(now.getTime() - 3 * 24 * 60 * MIN)));
  await db.delete(notices).where(lt(notices.createdAt, new Date(now.getTime() - 30 * 24 * 60 * MIN)));
}

const quietly = async (what: string, fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (e) {
    console.error(`scheduler: ${what} failed`, e);
  }
};

/**
 * One round of housekeeping. Every step stands alone: a courier outage must
 * not stop unpaid orders from being released, or backups from being taken.
 */
export async function tick(db: DB, now = new Date(), send?: PushSender) {
  await quietly("expire holds", () => expireHolds(db, now));
  const all = await db.select({ id: stores.id, settings: stores.settings }).from(stores).orderBy(asc(stores.id));
  const active = await db.select({ storeId: deliveries.storeId }).from(deliveries).where(inArray(deliveries.status, ["assigning", "on_going", "picked_up"]));
  for (const id of new Set(active.map((a) => a.storeId))) await quietly("courier sync", () => syncCouriers(db, id, 45_000));
  await quietly("watch", () => watch(db, now));
  const tz = all[0]?.settings.timezone ?? "Asia/Kuala_Lumpur";
  await quietly("backup", async () => {
    if (!(await backupDue(db, tz, now))) return;
    try {
      await runBackup(db, tz, now);
    } catch (e) {
      for (const s of all) {
        await notify(db, {
          storeId: s.id, audience: "owner", kind: "backup_failed", title: "今天的自动备份没有成功",
          body: "订单数据今天还没有备份。请让负责网站的人看一下运行日志。", url: "/admin?tab=settings", dedupe: `backup_failed:${localParts(now, tz).date}`,
        });
      }
      throw e;
    }
  });
  await quietly("notices", () => dispatchNotices(db, send, now));
  await quietly("tidy", () => tidy(db, now));
}

interface State { timer: ReturnType<typeof setInterval>; lastTickAt: number; running: boolean }
const g = globalThis as unknown as { __kaisenScheduler?: State };

/** When the last round finished, for the health check. */
export const lastTickAt = () => g.__kaisenScheduler?.lastTickAt ?? 0;

/**
 * Start the housekeeping loop of this server process. Without it, unpaid
 * orders were only released, and drivers only checked on, when somebody
 * happened to open a page.
 */
export function startScheduler(everyMs = 20_000) {
  if (g.__kaisenScheduler) return;
  const state: State = { lastTickAt: 0, running: false, timer: undefined as unknown as State["timer"] };
  const run = async () => {
    if (state.running) return;
    state.running = true;
    try {
      await tick(await getDb());
      state.lastTickAt = Date.now();
    } catch (e) {
      console.error("scheduler round failed", e);
    } finally {
      state.running = false;
    }
  };
  state.timer = setInterval(run, everyMs);
  state.timer.unref?.();
  g.__kaisenScheduler = state;
  onNoticeAdded(() => { void getDb().then((db) => dispatchNotices(db)).catch((e) => console.warn("notice dispatch failed", e)); });
  setTimeout(run, 1500).unref?.();
}
