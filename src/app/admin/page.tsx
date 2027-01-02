import Link from "next/link";
import { and, asc, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { getDb, type DB } from "@/db/client";
import { batchItems, batches, orders, products, pushSubs, staff, stores, type OrderStatus } from "@/db/schema";
import { expireHolds, qrOn, type Store } from "@/core/orders";
import { dayClose, listOrders, OPEN_STATUSES, prepList } from "@/core/reports";
import { formatMoney } from "@/core/money";
import { addDays, localParts, toLocalInput } from "@/core/time";
import { fmtDate, fmtTime } from "@/i18n";
import { requireStaff } from "../lib/session";
import ConfirmButton from "../lib/ConfirmButton";
import Live from "../lib/Live";
import { deliveryConf, VEHICLES } from "@/core/courier";
import { syncCouriers } from "@/core/delivery";
import { courierMode, isCourierTest } from "@/delivery";
import { isTestMode } from "@/payments/webhook";
import { latestBatch, nextBatchPlan, type BatchPlan } from "@/core/batches";
import { canBackup, lastBackup } from "@/core/backup";
import { vapid } from "@/core/push";
import { actPayQr, actBackupNow, actBatchClose, actBatchEdit, actBatchNew, actBatchRepeat, actCashCount, actDelivery, actPause, actPin, actProduct, actQuotaAll, actSettings, actSlotBook, actSlotReady, actStaffAdd, actStaffRemove, actStockAll, actStoreProfile, logout } from "./actions";
import { actPushRemove } from "./push";
import PushSetup from "./PushSetup";
import ImageField from "./ImageField";
import { hasFromPrice, sizesText } from "@/core/sizes";
import { CATEGORY_ZH, ERR_ZH, VEHICLE_ZH } from "./labels";
import OrderCard, { type CourierUi } from "./OrderCard";

export const dynamic = "force-dynamic";
export const metadata = { title: "店里后台" };

const TABS = [["orders", "订单"], ["prep", "备货单"], ["cash", "对账"], ["settings", "设置"]] as const;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default async function Admin({ searchParams }: PageProps<"/admin">) {
  const session = await requireStaff();
  const sp = await searchParams;
  const tab = TABS.some(([k]) => k === sp.tab) ? one(sp.tab) : "orders";
  const db = await getDb();
  await expireHolds(db);
  const [store] = await db.select().from(stores).where(eq(stores.id, session.storeId));
  const s = store.settings;
  const now = new Date();
  const today = localParts(now, s.timezone).date;
  const money = (c: number) => formatMoney(c, s.currency);
  // Catch up on drivers whose notifications did not arrive. Never lets a courier outage break the page.
  if (tab === "orders") await syncCouriers(db, store.id).catch((e) => console.warn("courier sync failed", e));
  const [{ n: toConfirm }] = await db.select({ n: sql<number>`count(*)::int` }).from(orders)
    .where(and(eq(orders.storeId, store.id), inArray(orders.status, ["pending_confirm", "refund_due"])));
  // Packed delivery orders whose driver fell through also wait on staff.
  const packed = await listOrders(db, store.id, { statuses: ["ready"], fulfil: "delivery" });
  const noDriver = packed.filter((o) => o.courier && ["canceled", "rejected", "expired"].includes(o.courier.status)).length;
  // Cancelled orders stay with staff until the customer has the money back.
  const unrefunded = (await listOrders(db, store.id, { unrefunded: true })).length;
  const todo = toConfirm + noDriver + unrefunded;
  // Paid orders not packed yet. A rise in this number is a new order: the page beeps.
  const [{ n: toPack }] = await db.select({ n: sql<number>`count(*)::int` }).from(orders)
    .where(and(eq(orders.storeId, store.id), eq(orders.status, "confirmed")));
  const close = await dayClose(db, store.id, today, s.timezone);
  // What came in today less what went back, so a refunded test order does not read as takings.
  const net = money(close.onlineCents + close.qrCents + close.cashCents - close.refundOnlineCents - close.refundQrCents - close.refundCashCents);
  const err = one(sp.err);
  const pushKey = (await vapid(db)).publicKey;
  // Pre-orders need an arrival that is still taking orders. The owner is told when there is none.
  const taking = await db.select({ id: batches.id }).from(batches).where(and(eq(batches.storeId, store.id), eq(batches.status, "open"), gt(batches.cutoffAt, now)));
  const last = session.role === "owner" && taking.length === 0 ? await latestBatch(db, store.id) : undefined;
  const next = last ? nextBatchPlan(last, s.timezone, now) : null;
  return (
    <>
      <div className="top">
        <b>{store.nameZh}</b>
        <span className="note" style={{ color: "#fff" }}>{session.name}</span>
        <form action={logout}><button>退出</button></form>
      </div>
      <main className="wrap">
        {err && <p className="banner" role="alert">{ERR_ZH[err] ?? "没有成功，请再试一次。"}</p>}
        <div className="figs">
          <Link className="fig" href="/admin?f=todo" prefetch={false} style={{ textDecoration: "none" }}><b style={todo ? { color: "var(--red)" } : {}}>{todo}</b><span>待你处理</span></Link>
          <Link className="fig" href="/admin?tab=prep" prefetch={false} style={{ textDecoration: "none" }}><b>{toPack}</b><span>待备货</span></Link>
          <Link className="fig" href="/admin?tab=cash" prefetch={false} style={{ textDecoration: "none" }}><b className={net.length > 8 ? "long" : ""}>{net}</b><span>今天净收</span></Link>
        </div>
        <form action={actPause} style={{ marginBottom: 12 }}>
          <input type="hidden" name="back" value={`/admin?tab=${tab}`} />
          <input type="hidden" name="paused" value={s.sameDayPaused ? "0" : "1"} />
          <button className={`btn block ${s.sameDayPaused ? "pri" : ""}`}>{s.sameDayPaused ? "当天单已暂停，点这里恢复接单" : "暂停接当天单"}</button>
        </form>
        {session.role === "owner" && !isCourierTest() && !deliveryConf(s).pickup.address.trim() && s.deliverySlots.length > 0 && (
          <p className="banner" role="alert">还没填司机取货的地址，客人现在算不出运费、下不了配送单。<Link href="/admin?tab=settings" prefetch={false} style={{ color: "#fff" }}>去“设置”里的“配送”填上</Link></p>
        )}
        {courierMode() === "live" && isTestMode() && !qrOn(s) && (
          <p className="banner" role="alert">注意：叫车已经是真的，按“叫车”会来真司机、从 Lalamove 钱包扣真钱；但客人付款还是模拟的，没有真收到钱。现在只给自己人试，不要把点单链接发给客人。</p>
        )}
        {next && tab !== "settings" && (
          <div className="panel" style={{ marginTop: 0, marginBottom: 12 }}>
            <b>现在没有开着的预订批次，客人订不了预订的菜。</b>
            <RepeatBatch plan={next} back={`/admin?tab=${tab}`} />
          </div>
        )}
        {tab === "orders" && <PushSetup vapidKey={pushKey} banner />}
        {(tab === "orders" || tab === "prep") && <Live everyMs={20000} waiting={todo + toPack} />}
        {tab === "orders" && <Orders db={db} store={store} today={today} f={one(sp.f) || "todo"} q={one(sp.q).slice(0, 40)} now={now.getTime()} />}
        {tab === "prep" && <Prep db={db} store={store} today={today} date={one(sp.d)} />}
        {tab === "cash" && <Cash db={db} store={store} today={today} date={one(sp.d)} />}
        {tab === "settings" && <Settings db={db} store={store} owner={session.role === "owner"} me={session.staffId} pushKey={pushKey} now={now} />}
      </main>
      <nav className="tabbar">
        {TABS.map(([k, label]) => <a key={k} href={`/admin?tab=${k}`} aria-current={tab === k}>{label}</a>)}
      </nav>
    </>
  );
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const cutoffZh = (local: string) => `${fmtDate("zh", local.slice(0, 10))} ${local.slice(11)}`;

/** One tap opens the same arrival again for next week (or the first week that still lies ahead). */
function RepeatBatch({ plan, back }: { plan: BatchPlan; back: string }) {
  return (
    <form action={actBatchRepeat} style={{ marginTop: 8 }}>
      <input type="hidden" name="back" value={back} />
      <p className="note">照上一批的安排开下一批：{fmtDate("zh", plan.arriveDate)} 到货，{cutoffZh(plan.cutoffLocal)} 截单，{plan.fulfilDates.map((d) => fmtDate("zh", d)).join("、")} 可取可送，限量照上一批。开了以后日期和限量都还能改。</p>
      <ConfirmButton className="btn pri" ask={`开下一批：${fmtDate("zh", plan.arriveDate)} 到货，${cutoffZh(plan.cutoffLocal)} 截单。确定吗？`}>一键开下一批</ConfirmButton>
    </form>
  );
}
const ROLE_ZH = { owner: "店主", staff: "店员", driver: "司机（已停用）" } as const;

async function Orders({ db, store, today, f, q, now }: { db: DB; store: Store; today: string; f: string; q: string; now: number }) {
  const conf = deliveryConf(store.settings);
  const courier: CourierUi = { vehicles: [...new Set([conf.serviceType, ...VEHICLES])], vehicle: conf.serviceType, test: isCourierTest(), pretend: courierMode() !== "live", liveCars: courierMode() === "live", now, today, cash: !!store.settings.acceptCash, slots: { pickup: store.settings.pickupSlots, delivery: store.settings.deliverySlots } };
  const filters: Record<string, { label: string; q: Parameters<typeof listOrders>[2] }> = {
    todo: { label: "没做完的", q: { statuses: OPEN_STATUSES } },
    today: { label: "今天", q: { fulfilDate: today } },
    tomorrow: { label: "明天", q: { fulfilDate: addDays(today, 1) } },
    done: { label: "已结束", q: { statuses: ["completed", "cancelled", "expired"] as OrderStatus[], limit: 60 } },
  };
  const cur = filters[f] ? f : "todo";
  // Searching looks through every order, whatever tab was open.
  const list = await listOrders(db, store.id, q ? { search: q, limit: 40 } : filters[cur].q);
  if (!q && cur === "todo") list.push(...await listOrders(db, store.id, { unrefunded: true }));
  const rank = (o: (typeof list)[number]) => (o.status === "pending_confirm" || o.status === "refund_due" || o.status === "cancelled"
    || (o.status === "ready" && !!o.courier && ["canceled", "rejected", "expired"].includes(o.courier.status)) ? 0 : 1);
  if (!q && cur === "todo") list.sort((a, b) => rank(a) - rank(b));
  if (q || cur === "done") list.sort((a, b) => b.id - a.id);
  const back = q ? `/admin?q=${encodeURIComponent(q)}` : `/admin?f=${cur}`;
  return (
    <>
      <form className="search" action="/admin" method="get">
        <input name="q" type="search" defaultValue={q} placeholder="找单：单号、姓名或电话" aria-label="找单" enterKeyHint="search" />
        <button className="btn sm">找</button>
      </form>
      {q ? <p className="note" style={{ marginBottom: 10 }}>“{q}”找到 {list.length} 张单。<a href={`/admin?f=${cur}`}>清除，回到列表</a></p> : (
        <div className="chips">
          {Object.entries(filters).map(([k, v]) => <a key={k} className="chip" href={`/admin?f=${k}`} aria-current={cur === k}>{v.label}</a>)}
        </div>
      )}
      {list.length === 0 && <p className="note">{q ? "没有找到。可以只输单号后几位，或电话的后四位。" : "这里没有订单。"}</p>}
      {list.map((o) => <OrderCard key={o.id} o={o} back={back} currency={store.settings.currency} courier={courier} />)}
    </>
  );
}

async function dateChoices(db: DB, store: Store, today: string): Promise<string[]> {
  const open = await db.select({ d: batches.fulfilDates }).from(batches).where(and(eq(batches.storeId, store.id), eq(batches.status, "open")));
  return [...new Set([today, addDays(today, 1), ...open.flatMap((b) => b.d)])].filter((d) => d >= today).sort();
}

async function Prep({ db, store, today, date }: { db: DB; store: Store; today: string; date: string }) {
  const d = DATE.test(date) ? date : today;
  const rows = await prepList(db, store.id, d);
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r.bySlot)))].sort();
  const head = (k: string) => `${k.startsWith("delivery") ? "配送" : "自取"} ${k.split("|")[1]}`;
  const cash = !!store.settings.acceptCash || rows.some((r) => r.unconfirmed > 0);
  const active = await listOrders(db, store.id, { fulfilDate: d, statuses: ["confirmed", "ready", "out_for_delivery"] });
  const slots = [...new Set(active.map((o) => `${o.fulfil}|${o.slot}`))].sort().map((key) => {
    const mine = active.filter((o) => `${o.fulfil}|${o.slot}` === key);
    const toCall = mine.filter((o) => o.fulfil === "delivery" && o.status !== "out_for_delivery" && o.lat != null && o.lng != null
      && !(o.courier && ["assigning", "on_going", "picked_up"].includes(o.courier.status))).length;
    return { key, fulfil: mine[0].fulfil, slot: mine[0].slot, total: mine.length, waiting: mine.filter((o) => o.status === "confirmed").length, toCall };
  });
  const slotFields = (x: { fulfil: string; slot: string }) => (<>
    <input type="hidden" name="back" value={`/admin?tab=prep&d=${d}`} /><input type="hidden" name="date" value={d} />
    <input type="hidden" name="fulfil" value={x.fulfil} /><input type="hidden" name="slot" value={x.slot} />
  </>);
  return (
    <>
      <div className="chips">
        {(await dateChoices(db, store, today)).map((x) => <a key={x} className="chip" href={`/admin?tab=prep&d=${x}`} aria-current={x === d}>{x === today ? "今天" : fmtDate("zh", x)}</a>)}
      </div>
      <h2>{fmtDate("zh", d)} 要备的货</h2>
      {rows.length === 0 ? <p className="note">这一天还没有订单。</p> : (
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead><tr><th>商品</th><th className="n">已订上</th>{keys.map((k) => <th key={k} className="n">{head(k)}</th>)}{cash && <th className="n">现金未确认</th>}</tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.productId}><td>{r.nameZh}</td><td className="n"><b>{r.confirmed}</b></td>
                  {keys.map((k) => <td key={k} className="n">{r.bySlot[k] ?? ""}</td>)}{cash && <td className="n">{r.unconfirmed || ""}</td>}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {slots.length > 0 && <h3 style={{ marginTop: 18 }}>按时段出货</h3>}
      {slots.map((x) => (
        <div className="panel" key={x.key} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <div style={{ marginRight: "auto" }}><b>{x.fulfil === "delivery" ? "配送" : "自取"} {x.slot}</b>
            <div className="note">共 {x.total} 单，待备 {x.waiting} 单{x.total - x.waiting > 0 ? `，已备好 ${x.total - x.waiting} 单` : ""}{x.fulfil === "delivery" ? `，还没叫车 ${x.toCall} 单` : ""}</div></div>
          {x.toCall > 0 && d !== today && <span className="note">送货日当天才能整批叫车</span>}
          {x.toCall > 0 && d === today && (
            <form action={actSlotBook}>{slotFields(x)}
              <ConfirmButton className="btn pri" ask={`${x.slot} 这个时段的 ${x.toCall} 单都备好了吗？确定后会一次叫 ${x.toCall} 辆车。`}>都备好了，{x.toCall} 单一起叫车</ConfirmButton>
            </form>
          )}
          {x.waiting > 0 && (
            <form action={actSlotReady}>{slotFields(x)}
              <ConfirmButton className={`btn ${x.fulfil === "delivery" ? "" : "pri"}`} ask={`${x.slot} 这个时段的 ${x.waiting} 单都备好了吗？`}>{x.fulfil === "delivery" ? "只标记备好，先不叫车" : `这 ${x.waiting} 单都备好了`}</ConfirmButton>
            </form>
          )}
          {x.waiting === 0 && x.toCall === 0 && <span className="tag ok">{x.fulfil === "delivery" ? "都叫车了" : "都备好了"}</span>}
        </div>
      ))}
      <p className="note" style={{ marginTop: 10 }}>{cash ? "“已订上”是已付款或店员已确认的单。“现金未确认”的还没占名额，确认后才会加进来。" : "“已订上”是已经付款成功的单。配送单备好后，在订单页按“备好了，叫车”。"}</p>
    </>
  );
}

async function Cash({ db, store, today, date }: { db: DB; store: Store; today: string; date: string }) {
  const s = store.settings;
  const d = DATE.test(date) ? date : today;
  const c = await dayClose(db, store.id, d, s.timezone);
  const money = (x: number) => formatMoney(x, s.currency);
  const drawer = c.cashCents - c.refundCashCents;
  // Cash lines only appear for a store that takes cash, or on a day that had some.
  const cash = !!s.acceptCash || c.cashRows.length > 0 || c.countedCents != null;
  const rows: [string, string][] = [
    ["线上收款", money(c.onlineCents)], ["其中手续费", money(c.onlineFeeCents)], ["线上原路退回", money(c.refundOnlineCents)],
    ...(qrOn(s) || c.qrCents > 0 || c.refundQrCents > 0 ? [["扫码收款（店员已核对）", money(c.qrCents)], ["转账退回", money(c.refundQrCents)], ["扫码净收", money(c.qrCents - c.refundQrCents)]] as [string, string][] : []),
    ...(cash ? [["现金收款", money(c.cashCents)], ["退现金", money(c.refundCashCents)]] as [string, string][] : []),
    ...(cash || c.refundCreditCents > 0 ? [["记作店内余额", money(c.refundCreditCents)]] as [string, string][] : []),
  ];
  const gap = c.deliveryFeesCents - c.courierCostCents;
  return (
    <>
      <div className="chips">
        {[0, -1, -2, -3, -4, -5, -6].map((n) => addDays(today, n)).map((x) => <a key={x} className="chip" href={`/admin?tab=cash&d=${x}`} aria-current={x === d}>{x === today ? "今天" : fmtDate("zh", x)}</a>)}
      </div>
      <h2>{fmtDate("zh", d)} 对账</h2>
      <table><tbody>{rows.map(([k, v]) => <tr key={k}><td>{k}</td><td className="n">{v}</td></tr>)}
        <tr><td><b>线上净收</b></td><td className="n"><b>{money(c.onlineCents - c.refundOnlineCents)}</b></td></tr>
        {cash && <tr><td><b>抽屉里应该有的现金</b></td><td className="n"><b>{money(drawer)}</b></td></tr>}
        {c.countedCents != null && <tr><td>实点现金</td><td className="n">{money(c.countedCents)}（{c.countedCents === drawer ? "对上了" : `差 ${money(c.countedCents - drawer)}`}）</td></tr>}
      </tbody></table>
      {cash && (
        <form action={actCashCount} className="rowform" style={{ marginTop: 12 }}>
          <input type="hidden" name="back" value={`/admin?tab=cash&d=${d}`} /><input type="hidden" name="date" value={d} />
          <label>收工时实点现金（{s.currency}）<input name="counted" type="number" step="0.01" min="0" required /></label>
          <button className="btn sm">记下来</button>
        </form>
      )}

      <h3 style={{ marginTop: 20 }}>配送：收的运费和叫车花的钱</h3>
      <p className="note">按这一天叫的车算，只算司机真的来了的趟数；叫了又取消的不花钱。车费从 Lalamove 钱包里扣，可以和 Lalamove 后台当天的记录对一下。</p>
      <table><tbody>
        <tr><td>这些单客人付的运费</td><td className="n">{money(c.deliveryFeesCents)}</td></tr>
        <tr><td>叫车花的钱（含小费）</td><td className="n">{money(c.courierCostCents)}</td></tr>
        <tr><td><b>{gap > 0 ? "运费多出来" : gap < 0 ? "店里贴的运费" : "运费和车费"}</b></td><td className="n"><b>{gap === 0 ? "刚好打平" : money(Math.abs(gap))}</b></td></tr>
      </tbody></table>
      {c.courierRows.length > 0 && (
        <table style={{ marginTop: 8 }}><thead><tr><th>订单</th><th className="n">客人付</th><th className="n">车费</th><th className="n">趟数</th></tr></thead>
          <tbody>{c.courierRows.map((r) => (
            <tr key={r.orderCode}><td>{r.orderCode}</td><td className="n">{money(r.feeCents)}</td><td className="n">{money(r.costCents)}</td><td className="n">{r.trips > 1 ? <b>{r.trips}</b> : r.trips || ""}</td></tr>
          ))}</tbody>
        </table>
      )}

      {cash && <>
        <h3 style={{ marginTop: 20 }}>现金明细</h3>
        {c.cashRows.length === 0 ? <p className="note">这一天没有现金进出。</p> : (
          <table><thead><tr><th>时间</th><th>订单</th><th>谁收的</th><th className="n">金额</th></tr></thead>
            <tbody>{c.cashRows.map((r, i) => <tr key={i}><td>{fmtTime(r.at, s.timezone)}</td><td>{r.orderCode}</td><td>{r.staffName ?? ""}</td><td className="n">{money(r.amountCents)}</td></tr>)}</tbody>
          </table>
        )}
      </>}
      <p className="note" style={{ marginTop: 10 }}>线上收款按付款成功的时间算在当天。收款公司的到账日和实际到账金额，等定了收款公司后加进来核对。</p>
    </>
  );
}

async function Settings({ db, store, owner, me, pushKey, now }: { db: DB; store: Store; owner: boolean; me: number; pushKey: string; now: Date }) {
  const s = store.settings;
  const list = await db.select().from(products).where(eq(products.storeId, store.id)).orderBy(asc(products.sort), asc(products.id));
  const open = await db.select().from(batches).where(and(eq(batches.storeId, store.id), eq(batches.status, "open"))).orderBy(desc(batches.id));
  const items = open.length ? await db.select().from(batchItems).where(inArray(batchItems.batchId, open.map((b) => b.id))) : [];
  const people = owner ? (await db.select({ id: staff.id, name: staff.name, role: staff.role }).from(staff)
    .where(and(eq(staff.storeId, store.id), eq(staff.active, true))).orderBy(asc(staff.id))).filter((m) => m.role !== "driver") : [];
  const devices = owner ? await db.select().from(pushSubs).where(eq(pushSubs.storeId, store.id)).orderBy(asc(pushSubs.staffId), asc(pushSubs.id)) : [];
  const newest = owner ? await latestBatch(db, store.id) : undefined;
  const plan = newest ? nextBatchPlan(newest, s.timezone, now) : null;
  const backup = owner && canBackup(db) ? await lastBackup(db) : null;
  const dc = deliveryConf(s);
  const set = !!s.delivery?.pickup?.address;
  const back = <input type="hidden" name="back" value="/admin?tab=settings" />;
  const rm = (c: number | null) => (c == null ? "" : String(c / 100));
  return (
    <>
      <h2>新订单通知</h2>
      <PushSetup vapidKey={pushKey} />
      <h2 style={{ marginTop: 28 }}>今天的现货（当天单用）</h2>
      <p className="note">留空表示不限量。柜台卖掉了就在这里改小，网上马上跟着变。</p>
      <form action={actStockAll} className="panel" style={{ marginTop: 8 }}>{back}
        <div className="bulk">
          {list.filter((p) => p.sellSameday && p.active).map((p) => (
            <label key={p.id} style={{ display: "contents" }}><span>{p.nameZh}</span>
              <input name={`stock_${p.id}`} type="number" inputMode="numeric" min="0" defaultValue={p.sameDayStock ?? ""} placeholder="不限" aria-label={`${p.nameZh} 现货`} /></label>
          ))}
        </div>
        <button className="btn pri block" style={{ marginTop: 12 }}>保存全部现货</button>
      </form>
      {!owner && <p className="note" style={{ marginTop: 20 }}>其他设置要用店主的密码登录才能改。</p>}
      {owner && <>
        <h2 style={{ marginTop: 28 }}>预订批次和限量</h2>
        {open.map((b) => (
          <div className="panel" key={b.id}>
            <h3>{b.nameZh} · 到货 {fmtDate("zh", b.arriveDate)}</h3>
            <p className="note">截单 {toLocalInput(b.cutoffAt, s.timezone).replace("T", " ")} · 可取可送的日期 {b.fulfilDates.join("、")}</p>
            <form action={actQuotaAll} style={{ marginTop: 10 }}>{back}<input type="hidden" name="batchId" value={b.id} />
              <div className="bulk">
                {list.filter((p) => p.sellPreorder && p.active).map((p) => {
                  const it = items.find((i) => i.batchId === b.id && i.productId === p.id);
                  return (
                    <label key={p.id} style={{ display: "contents" }}><span>{p.nameZh}<small>已订 {it?.reserved ?? 0}</small></span>
                      <input name={`quota_${p.id}`} type="number" inputMode="numeric" min="0" defaultValue={it?.quota ?? 0} required aria-label={`${p.nameZh} 限量`} /></label>
                  );
                })}
              </div>
              <button className="btn pri block" style={{ marginTop: 12 }}>保存这一批的全部限量</button>
            </form>
            <details style={{ marginTop: 12 }}><summary>改这一批的名称、截单时间或日期</summary>
              <form action={actBatchEdit} className="rowform" style={{ marginTop: 8 }}>{back}<input type="hidden" name="batchId" value={b.id} />
                <label>名称（中文）<input name="nameZh" defaultValue={b.nameZh} required /></label>
                <label>名称（英文）<input name="nameEn" defaultValue={b.nameEn} /></label>
                <label>到货日<input name="arriveDate" type="date" defaultValue={b.arriveDate} required /></label>
                <label>截单时间<input name="cutoff" type="datetime-local" defaultValue={toLocalInput(b.cutoffAt, s.timezone)} required /></label>
                {[0, 1, 2].map((i) => <label key={i}>可取可送的第 {i + 1} 天{i > 0 ? "（没有就留空）" : ""}<input name="fulfilDate" type="date" defaultValue={b.fulfilDates[i] ?? ""} required={i === 0} /></label>)}
                <button className="btn sm">保存改动</button>
              </form>
              <p className="note">已经有客人订了的日期不能拿掉。</p>
            </details>
            <form action={actBatchClose} style={{ marginTop: 12 }}>{back}<input type="hidden" name="batchId" value={b.id} /><ConfirmButton className="btn sm" ask="现在截单后，客人就不能再预订这一批了。确定吗？">现在截单</ConfirmButton></form>
          </div>
        ))}
        {plan && <div className="panel"><b>开下一批</b><RepeatBatch plan={plan} back="/admin?tab=settings" /></div>}
        <details className="panel"><summary><b>{plan ? "自己填日期开一批" : "开新一批"}</b></summary>
          <form action={actBatchNew} className="rowform" style={{ marginTop: 8 }}>{back}
            <label>名称（中文）<input name="nameZh" defaultValue="本周到货" /></label>
            <label>名称（英文）<input name="nameEn" defaultValue="This week's arrival" /></label>
            <label>到货日<input name="arriveDate" type="date" required /></label>
            <label>截单时间<input name="cutoff" type="datetime-local" required /></label>
            <label>可取可送的第 1 天<input name="fulfilDate" type="date" required /></label>
            <label>第 2 天（没有就不选）<input name="fulfilDate" type="date" /></label>
            <label>第 3 天（没有就不选）<input name="fulfilDate" type="date" /></label>
            <button className="btn sm">开批</button>
          </form>
          <p className="note">限量会先照上一批复制过来，开批后可以一起改。</p>
        </details>

        <h2 style={{ marginTop: 28 }}>商品</h2>
        {[...list, null].map((p) => (
          <details className="panel" key={p?.id ?? "new"}><summary><b>{p ? `${p.nameZh} · ${formatMoney(p.priceCents, s.currency)}${hasFromPrice(p.options) ? " 起" : ""}${p.active ? "" : "（已下架）"}` : "加一个商品"}</b></summary>
            <form action={actProduct} className="rowform" style={{ marginTop: 8 }}>{back}<input type="hidden" name="productId" value={p?.id ?? ""} />
              <label>中文名<input name="nameZh" defaultValue={p?.nameZh} required /></label>
              <label>英文名<input name="nameEn" defaultValue={p?.nameEn} /></label>
              <label>中文说明<input name="descZh" defaultValue={p?.descZh} /></label>
              <label>英文说明<input name="descEn" defaultValue={p?.descEn} /></label>
              <label>价格（{s.currency}）<input name="price" type="number" step="0.01" min="0" defaultValue={rm(p?.priceCents ?? null)} /></label>
              <label className="wide">规格（同一种货有几个重量或大小时才填，每行一个：名称, 价格。填了就以这里为准，上面的价格不用管）
                <textarea name="sizes" rows={4} placeholder={"100g, 40\n300g, 120\n500g, 200\n1kg, 400"} defaultValue={p ? sizesText(p.priceCents, p.options) : ""} /></label>
              <label>类别<select name="category" defaultValue={p?.category ?? "main"}>
                {Object.entries(CATEGORY_ZH).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
              <label>排序<input name="sort" type="number" defaultValue={p?.sort ?? 50} /></label>
              <ImageField name="image" label="照片" initial={[p?.image ?? ""]} />
              <label>当天现货（空为不限）<input name="sameDayStock" type="number" min="0" defaultValue={p?.sameDayStock ?? ""} /></label>
              <label className="check"><input type="checkbox" name="active" defaultChecked={p?.active ?? true} />上架</label>
              <label className="check"><input type="checkbox" name="sellPreorder" defaultChecked={p?.sellPreorder ?? true} />可预订</label>
              <label className="check"><input type="checkbox" name="sellSameday" defaultChecked={p?.sellSameday ?? false} />当天单可买</label>
              <button className="btn sm">保存</button>
            </form>
          </details>
        ))}

        <h2 style={{ marginTop: 28 }}>配送（Lalamove）</h2>
        {!set && <p className="banner">还没填司机来取货的地址。填好之前，运费是按吉隆坡市中心到客人的距离算的，不准。</p>}
        <p className="note">{{
          mock: "现在是模拟司机：不会真的叫车，也不会扣钱。接上 Lalamove 账号后这里会变。",
          sandbox: "现在接的是 Lalamove 的测试环境：报价和叫车都走 Lalamove 的接口，但不会有真司机来，扣的也是测试钱包里的假钱。运费是 Lalamove 给的测试价，不是真实价格。",
          live: "已接 Lalamove 正式环境：按“叫车”会真的叫司机，并从 Lalamove 钱包扣车费。",
        }[courierMode()]}</p>
        <form action={actDelivery} className="rowform" style={{ marginTop: 8 }}>{back}
          <label style={{ gridColumn: "1/-1" }}>司机取货的地址（写给司机看，尽量详细）<input name="pickupAddress" defaultValue={dc.pickup.address} required maxLength={300} /></label>
          <label style={{ gridColumn: "1/-1" }}>店的位置坐标（在 Google 地图上长按店门口，把出现的那串数字贴进来）
            <input name="pickupAt" defaultValue={`${dc.pickup.lat}, ${dc.pickup.lng}`} required inputMode="text" placeholder="3.1390, 101.6869" /></label>
          <label>交货联系人<input name="pickupName" defaultValue={dc.pickup.name} required maxLength={80} /></label>
          <label>联系人电话（带国家码，如 60123456789）<input name="pickupPhone" defaultValue={dc.pickup.phone} required inputMode="tel" /></label>
          <label>最远送多少公里（留空就是不限）<input name="maxKm" type="number" min="1" max="1000" defaultValue={dc.maxKm || ""} placeholder="不限，Lalamove 肯送就送" /></label>
          <label>平时叫的车型<select name="serviceType" defaultValue={dc.serviceType}>
            {[...new Set([dc.serviceType, ...VEHICLES])].map((v) => <option key={v} value={v}>{VEHICLE_ZH[v] ?? v}</option>)}</select></label>
          <label>运费怎么算<select name="pricing" defaultValue={dc.pricing}>
            <option value="quote">按 Lalamove 的实时报价，客人付</option><option value="zones">按邮编分区收固定运费</option></select></label>
          <label className="check"><input type="checkbox" name="thermalBag" defaultChecked={dc.thermalBag} />摩托车要带保温袋的（Lalamove 可能另收一点钱，算进运费）</label>
          <label className="check"><input type="checkbox" name="acceptCash" defaultChecked={!!s.acceptCash} />也收现金（现在不用，以后店里柜台再开）</label>
          <button className="btn sea">保存配送设置</button>
        </form>

        <h2 style={{ marginTop: 28 }}>扫码收款</h2>
        <p className="note">用店里自己的收款码（DuitNow、TNG 这类立牌上的码）收钱。客人下单后看到这张码和要付的金额，付完按“我已付款”；店员在银行 App 里看到钱到了，再在订单上按“确认”。银行不会自动通知网站，所以每一笔都要人核对。打开以后，客人就不再走线上付款页。</p>
        <form action={actPayQr} className="rowform">{back}
          <ImageField name="qrImage" label="收款码图片（要清楚、正对着拍，或者用银行 App 里导出的图）" initial={[s.payQr?.image ?? ""]} />
          <label>收款户名（客人扫码后 App 里会显示的名字，方便他核对）<input name="qrPayee" defaultValue={s.payQr?.payee ?? ""} maxLength={60} /></label>
          <label className="check"><input type="checkbox" name="qrOn" defaultChecked={!!s.payQr?.on} />用这张码收款</label>
          <button className="btn sea">保存扫码收款</button>
        </form>

        <h2 style={{ marginTop: 28 }}>接单规则</h2>
        <form action={actSettings} className="rowform">{back}
          <label>当天单开始接单<input name="openTime" defaultValue={s.openTime} required /></label>
          <label>当天单停止接单<input name="closeTime" defaultValue={s.closeTime} required /></label>
          <label>当天单最少提前（分钟）<input name="sameDayLeadMin" type="number" min="0" defaultValue={s.sameDayLeadMin} required /></label>
          <label>线上付款保留名额（分钟）<input name="holdMinutes" type="number" min="1" defaultValue={s.holdMinutes} required /></label>
          <label>自取时段（逗号隔开）<input name="pickupSlots" defaultValue={s.pickupSlots.join(", ")} required /></label>
          <label>每个自取时段最多几单<input name="pickupSlotCapacity" type="number" min="0" defaultValue={s.pickupSlotCapacity} required /></label>
          <label>配送时段（逗号隔开）<input name="deliverySlots" defaultValue={s.deliverySlots.join(", ")} /></label>
          <label>每个配送时段最多几单<input name="deliverySlotCapacity" type="number" min="0" defaultValue={s.deliverySlotCapacity} required /></label>
          <label>配送起送金额<input name="deliveryMin" type="number" step="0.01" min="0" defaultValue={rm(s.deliveryMinCents)} required /></label>
          <label>满多少免运费（空为不免）<input name="freeDeliveryMin" type="number" step="0.01" min="0" defaultValue={rm(s.freeDeliveryMinCents)} /></label>
          <label>店里的 WhatsApp 号码<input name="whatsapp" defaultValue={s.whatsapp} /></label>
          <label style={{ gridColumn: "1/-1" }}>菜单上方的提示（中文）<input name="noticeZh" defaultValue={s.noticeZh} /></label>
          <label style={{ gridColumn: "1/-1" }}>菜单上方的提示（英文）<input name="noticeEn" defaultValue={s.noticeEn} /></label>
          <details style={{ gridColumn: "1/-1" }}><summary>分区固定运费和现金上限（{dc.pricing === "zones" || s.acceptCash ? "正在用" : "现在没在用"}）</summary>
            <div className="rowform" style={{ marginTop: 8 }}>
              <label>配送单现金上限<input name="cashDeliveryCap" type="number" step="0.01" min="0" defaultValue={rm(s.cashDeliveryCapCents)} required /></label>
              <label style={{ gridColumn: "1/-1" }}>配送区，一行一个：中文名 | 英文名 | 邮编（逗号隔开，5* 表示 5 开头的都算）| 运费
                <textarea name="zones" rows={4} className="in" defaultValue={s.zones.map((z) => `${z.nameZh} | ${z.nameEn} | ${z.postcodes.join(",")} | ${z.feeCents / 100}`).join("\n")} /></label>
            </div>
          </details>
          <button className="btn sea">保存规则</button>
        </form>

        <h2 style={{ marginTop: 28 }}>店名和门面照片</h2>
        <form action={actStoreProfile} className="rowform">{back}
          <label>店名（中文）<input name="nameZh" defaultValue={store.nameZh} required maxLength={40} /></label>
          <label>店名（英文）<input name="nameEn" defaultValue={store.nameEn} maxLength={60} /></label>
          <ImageField name="heroImage" label="菜单最上面的大图" initial={[s.heroImage ?? ""]} />
          <ImageField name="gallery" label="大图下面的一排小图（最多 8 张）" initial={s.gallery ?? []} max={8} />
          <button className="btn sm">保存店名和照片</button>
        </form>

        <h2 style={{ marginTop: 28 }}>店员和登录密码</h2>
        <p className="note">每个人一个密码，6 到 8 位数字，不能和别人的一样。改密码或移除后，那个人已经登录的手机会马上被退出。</p>
        {people.map((m) => (
          <div className="panel" key={m.id} style={{ marginTop: 8 }}>
            <b>{m.name}</b> <span className="note">{ROLE_ZH[m.role]}{m.id === me ? "，就是你" : ""}</span>
            <form action={actPin} className="rowform" style={{ marginTop: 8 }}>{back}<input type="hidden" name="staffId" value={m.id} />
              <label>新密码<input name="pin" type="password" inputMode="numeric" pattern="\d{6,8}" autoComplete="new-password" required aria-label={`${m.name} 的新密码`} /></label>
              <button className="btn sm">改密码</button>
            </form>
            {m.id !== me && (
              <form action={actStaffRemove} style={{ marginTop: 8 }}>{back}<input type="hidden" name="staffId" value={m.id} />
                <ConfirmButton className="btn sm" ask={`移除 ${m.name} 后，这个人马上不能登录，手机也不再收到通知。确定吗？`}>移除 {m.name}</ConfirmButton>
              </form>
            )}
          </div>
        ))}
        <details className="panel"><summary><b>加一个人</b></summary>
          <form action={actStaffAdd} className="rowform" style={{ marginTop: 8 }}>{back}
            <label>名字<input name="name" required maxLength={30} /></label>
            <label>登录密码（6 到 8 位数字）<input name="pin" type="password" inputMode="numeric" pattern="\d{6,8}" autoComplete="new-password" required /></label>
            <label>身份<select name="role" defaultValue="staff"><option value="staff">店员（接单、备货、退款）</option><option value="owner">店主（另外能改设置和密码）</option></select></label>
            <button className="btn sm">加进来</button>
          </form>
        </details>

        <h2 style={{ marginTop: 28 }}>会收到通知的设备</h2>
        {devices.length === 0 ? <p className="note">还没有设备开启通知。每个人在自己的手机上打开后台，点“开启通知”就行。</p> : (
          <table><tbody>{devices.map((d) => (
            <tr key={d.id}><td>{people.find((m) => m.id === d.staffId)?.name ?? "已移除的人"}<div className="note">{d.label || "设备"}{d.lastOkAt ? ` · 上次送达 ${fmtDate("zh", localParts(d.lastOkAt, s.timezone).date)} ${fmtTime(d.lastOkAt, s.timezone)}` : " · 还没送达过"}</div></td>
              <td className="n"><form action={actPushRemove}><input type="hidden" name="id" value={d.id} /><button className="btn sm">不再通知</button></form></td></tr>
          ))}</tbody></table>
        )}

        <h2 style={{ marginTop: 28 }}>数据备份</h2>
        {canBackup(db) ? <>
          <p className="note">每天凌晨 4 点后自动备份一次，留最近 14 份。{backup ? `上一次：${fmtDate("zh", localParts(new Date(backup.at), s.timezone).date)} ${fmtTime(new Date(backup.at), s.timezone)}，${(backup.bytes / 1048576).toFixed(1)} MB。` : "还没有备份过。"}</p>
          <form action={actBackupNow} style={{ marginTop: 8 }}>{back}<button className="btn sm">现在备份一次</button></form>
        </> : null}
      </>}
    </>
  );
}
