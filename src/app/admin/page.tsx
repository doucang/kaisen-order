import Link from "next/link";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb, type DB } from "@/db/client";
import { batchItems, batches, orders, products, staff, stores, type OrderStatus } from "@/db/schema";
import { expireHolds, type Store } from "@/core/orders";
import { dayClose, listOrders, OPEN_STATUSES, prepList } from "@/core/reports";
import { formatMoney } from "@/core/money";
import { addDays, localParts, toLocalInput } from "@/core/time";
import { fmtDate, fmtTime } from "@/i18n";
import { requireStaff } from "../lib/session";
import ConfirmButton from "../lib/ConfirmButton";
import Live from "../lib/Live";
import { actBatchClose, actBatchNew, actCashCount, actPause, actPin, actProduct, actQuotaAll, actSettings, actSlotReady, actStockAll, logout } from "./actions";
import { CATEGORY_ZH, ERR_ZH } from "./labels";
import OrderCard from "./OrderCard";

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
  const today = localParts(new Date(), s.timezone).date;
  const money = (c: number) => formatMoney(c, s.currency);
  const [{ n: toConfirm }] = await db.select({ n: sql<number>`count(*)::int` }).from(orders)
    .where(and(eq(orders.storeId, store.id), inArray(orders.status, ["pending_confirm", "refund_due"])));
  const [{ n: todayCount }] = await db.select({ n: sql<number>`count(*)::int` }).from(orders)
    .where(and(eq(orders.storeId, store.id), eq(orders.fulfilDate, today), inArray(orders.status, ["confirmed", "ready", "out_for_delivery", "completed"])));
  const close = await dayClose(db, store.id, today, s.timezone);
  const err = one(sp.err);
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
          <Link className="fig" href="/admin?f=todo" prefetch={false} style={{ textDecoration: "none" }}><b style={toConfirm ? { color: "var(--red)" } : {}}>{toConfirm}</b><span>待你处理</span></Link>
          <div className="fig"><b>{todayCount}</b><span>今天的单</span></div>
          <div className="fig"><b>{money(close.onlineCents + close.cashCents)}</b><span>今天已收</span></div>
        </div>
        <form action={actPause} style={{ marginBottom: 12 }}>
          <input type="hidden" name="back" value={`/admin?tab=${tab}`} />
          <input type="hidden" name="paused" value={s.sameDayPaused ? "0" : "1"} />
          <button className={`btn block ${s.sameDayPaused ? "pri" : ""}`}>{s.sameDayPaused ? "当天单已暂停，点这里恢复接单" : "暂停接当天单"}</button>
        </form>
        {(tab === "orders" || tab === "prep") && <Live everyMs={20000} waiting={toConfirm} />}
        {tab === "orders" && <Orders db={db} store={store} today={today} f={one(sp.f) || "todo"} q={one(sp.q).slice(0, 40)} />}
        {tab === "prep" && <Prep db={db} store={store} today={today} date={one(sp.d)} />}
        {tab === "cash" && <Cash db={db} store={store} today={today} date={one(sp.d)} />}
        {tab === "settings" && <Settings db={db} store={store} owner={session.role === "owner"} />}
      </main>
      <nav className="tabbar">
        {TABS.map(([k, label]) => <a key={k} href={`/admin?tab=${k}`} aria-current={tab === k}>{label}</a>)}
      </nav>
    </>
  );
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ROLE_ZH = { owner: "店主", staff: "店员", driver: "司机" } as const;

async function Orders({ db, store, today, f, q }: { db: DB; store: Store; today: string; f: string; q: string }) {
  const filters: Record<string, { label: string; q: Parameters<typeof listOrders>[2] }> = {
    todo: { label: "没做完的", q: { statuses: OPEN_STATUSES } },
    today: { label: "今天", q: { fulfilDate: today } },
    tomorrow: { label: "明天", q: { fulfilDate: addDays(today, 1) } },
    done: { label: "已结束", q: { statuses: ["completed", "cancelled", "expired"] as OrderStatus[], limit: 60 } },
  };
  const cur = filters[f] ? f : "todo";
  // Searching looks through every order, whatever tab was open.
  const list = await listOrders(db, store.id, q ? { search: q, limit: 40 } : filters[cur].q);
  const rank = (st: OrderStatus) => (st === "pending_confirm" || st === "refund_due" ? 0 : 1);
  if (!q && cur === "todo") list.sort((a, b) => rank(a.status) - rank(b.status));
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
      {list.map((o) => <OrderCard key={o.id} o={o} back={back} currency={store.settings.currency} />)}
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
  const active = await listOrders(db, store.id, { fulfilDate: d, statuses: ["confirmed", "ready", "out_for_delivery"] });
  const slots = [...new Set(active.map((o) => `${o.fulfil}|${o.slot}`))].sort().map((key) => {
    const mine = active.filter((o) => `${o.fulfil}|${o.slot}` === key);
    return { key, fulfil: mine[0].fulfil, slot: mine[0].slot, total: mine.length, waiting: mine.filter((o) => o.status === "confirmed").length };
  });
  return (
    <>
      <div className="chips">
        {(await dateChoices(db, store, today)).map((x) => <a key={x} className="chip" href={`/admin?tab=prep&d=${x}`} aria-current={x === d}>{x === today ? "今天" : fmtDate("zh", x)}</a>)}
      </div>
      <h2>{fmtDate("zh", d)} 要备的货</h2>
      {rows.length === 0 ? <p className="note">这一天还没有订单。</p> : (
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead><tr><th>商品</th><th className="n">已订上</th>{keys.map((k) => <th key={k} className="n">{head(k)}</th>)}<th className="n">现金未确认</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.productId}><td>{r.nameZh}</td><td className="n"><b>{r.confirmed}</b></td>
                  {keys.map((k) => <td key={k} className="n">{r.bySlot[k] ?? ""}</td>)}<td className="n">{r.unconfirmed || ""}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {slots.length > 0 && <h3 style={{ marginTop: 18 }}>按时段出货</h3>}
      {slots.map((x) => (
        <form action={actSlotReady} className="panel" key={x.key} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <input type="hidden" name="back" value={`/admin?tab=prep&d=${d}`} /><input type="hidden" name="date" value={d} />
          <input type="hidden" name="fulfil" value={x.fulfil} /><input type="hidden" name="slot" value={x.slot} />
          <div style={{ marginRight: "auto" }}><b>{x.fulfil === "delivery" ? "配送" : "自取"} {x.slot}</b>
            <div className="note">共 {x.total} 单，待备 {x.waiting} 单{x.total - x.waiting > 0 ? `，已备好 ${x.total - x.waiting} 单` : ""}</div></div>
          {x.waiting > 0 ? <ConfirmButton className="btn pri" ask={`${x.slot} 这个时段的 ${x.waiting} 单都备好了吗？`}>这 {x.waiting} 单都备好了</ConfirmButton> : <span className="tag ok">都备好了</span>}
        </form>
      ))}
      <p className="note" style={{ marginTop: 10 }}>“已订上”是已付款或店员已确认的单。“现金未确认”的还没占名额，确认后才会加进来。</p>
    </>
  );
}

async function Cash({ db, store, today, date }: { db: DB; store: Store; today: string; date: string }) {
  const s = store.settings;
  const d = DATE.test(date) ? date : today;
  const c = await dayClose(db, store.id, d, s.timezone);
  const money = (x: number) => formatMoney(x, s.currency);
  const drawer = c.cashCents - c.refundCashCents;
  const rows: [string, string][] = [
    ["线上收款", money(c.onlineCents)], ["其中手续费", money(c.onlineFeeCents)], ["线上原路退回", money(c.refundOnlineCents)],
    ["现金收款", money(c.cashCents)], ["退现金", money(c.refundCashCents)], ["记作店内余额", money(c.refundCreditCents)],
  ];
  return (
    <>
      <div className="chips">
        {[0, -1, -2, -3, -4, -5, -6].map((n) => addDays(today, n)).map((x) => <a key={x} className="chip" href={`/admin?tab=cash&d=${x}`} aria-current={x === d}>{x === today ? "今天" : fmtDate("zh", x)}</a>)}
      </div>
      <h2>{fmtDate("zh", d)} 对账</h2>
      <table><tbody>{rows.map(([k, v]) => <tr key={k}><td>{k}</td><td className="n">{v}</td></tr>)}
        <tr><td><b>抽屉里应该有的现金</b></td><td className="n"><b>{money(drawer)}</b></td></tr>
        {c.countedCents != null && <tr><td>实点现金</td><td className="n">{money(c.countedCents)}（{c.countedCents === drawer ? "对上了" : `差 ${money(c.countedCents - drawer)}`}）</td></tr>}
      </tbody></table>
      <form action={actCashCount} className="rowform" style={{ marginTop: 12 }}>
        <input type="hidden" name="back" value={`/admin?tab=cash&d=${d}`} /><input type="hidden" name="date" value={d} />
        <label>收工时实点现金（{s.currency}）<input name="counted" type="number" step="0.01" min="0" required /></label>
        <button className="btn sm">记下来</button>
      </form>
      <h3 style={{ marginTop: 20 }}>现金明细</h3>
      {c.cashRows.length === 0 ? <p className="note">这一天没有现金进出。</p> : (
        <table><thead><tr><th>时间</th><th>订单</th><th>谁收的</th><th className="n">金额</th></tr></thead>
          <tbody>{c.cashRows.map((r, i) => <tr key={i}><td>{fmtTime(r.at, s.timezone)}</td><td>{r.orderCode}</td><td>{r.staffName ?? ""}</td><td className="n">{money(r.amountCents)}</td></tr>)}</tbody>
        </table>
      )}
      <p className="note" style={{ marginTop: 10 }}>线上收款按付款成功的时间算在当天。收款公司的到账日和实际到账金额，等定了收款公司后加进来核对。</p>
    </>
  );
}

async function Settings({ db, store, owner }: { db: DB; store: Store; owner: boolean }) {
  const s = store.settings;
  const list = await db.select().from(products).where(eq(products.storeId, store.id)).orderBy(asc(products.sort), asc(products.id));
  const open = await db.select().from(batches).where(and(eq(batches.storeId, store.id), eq(batches.status, "open"))).orderBy(desc(batches.id));
  const items = open.length ? await db.select().from(batchItems).where(inArray(batchItems.batchId, open.map((b) => b.id))) : [];
  const people = owner ? await db.select({ id: staff.id, name: staff.name, role: staff.role }).from(staff)
    .where(and(eq(staff.storeId, store.id), eq(staff.active, true))).orderBy(asc(staff.id)) : [];
  const back = <input type="hidden" name="back" value="/admin?tab=settings" />;
  const rm = (c: number | null) => (c == null ? "" : String(c / 100));
  return (
    <>
      <h2>今天的现货（当天单用）</h2>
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
            <form action={actBatchClose} style={{ marginTop: 12 }}>{back}<input type="hidden" name="batchId" value={b.id} /><ConfirmButton className="btn sm" ask="现在截单后，客人就不能再预订这一批了。确定吗？">现在截单</ConfirmButton></form>
          </div>
        ))}
        <details className="panel"><summary><b>开新一批</b></summary>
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
          <details className="panel" key={p?.id ?? "new"}><summary><b>{p ? `${p.nameZh} · ${formatMoney(p.priceCents, s.currency)}${p.active ? "" : "（已下架）"}` : "加一个商品"}</b></summary>
            <form action={actProduct} className="rowform" style={{ marginTop: 8 }}>{back}<input type="hidden" name="productId" value={p?.id ?? ""} />
              <label>中文名<input name="nameZh" defaultValue={p?.nameZh} required /></label>
              <label>英文名<input name="nameEn" defaultValue={p?.nameEn} /></label>
              <label>中文说明<input name="descZh" defaultValue={p?.descZh} /></label>
              <label>英文说明<input name="descEn" defaultValue={p?.descEn} /></label>
              <label>价格（{s.currency}）<input name="price" type="number" step="0.01" min="0" defaultValue={rm(p?.priceCents ?? null)} required /></label>
              <label>类别<select name="category" defaultValue={p?.category ?? "main"}>
                {Object.entries(CATEGORY_ZH).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
              <label>排序<input name="sort" type="number" defaultValue={p?.sort ?? 50} /></label>
              <label>图片地址<input name="image" defaultValue={p?.image ?? ""} /></label>
              <label>当天现货（空为不限）<input name="sameDayStock" type="number" min="0" defaultValue={p?.sameDayStock ?? ""} /></label>
              <label className="check"><input type="checkbox" name="active" defaultChecked={p?.active ?? true} />上架</label>
              <label className="check"><input type="checkbox" name="sellPreorder" defaultChecked={p?.sellPreorder ?? true} />可预订</label>
              <label className="check"><input type="checkbox" name="sellSameday" defaultChecked={p?.sellSameday ?? false} />当天单可买</label>
              <button className="btn sm">保存</button>
            </form>
          </details>
        ))}

        <h2 style={{ marginTop: 28 }}>接单和配送规则</h2>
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
          <label>配送单现金上限<input name="cashDeliveryCap" type="number" step="0.01" min="0" defaultValue={rm(s.cashDeliveryCapCents)} required /></label>
          <label>店里的 WhatsApp 号码<input name="whatsapp" defaultValue={s.whatsapp} /></label>
          <label style={{ gridColumn: "1/-1" }}>配送区，一行一个：中文名 | 英文名 | 邮编（逗号隔开，5* 表示 5 开头的都算）| 运费
            <textarea name="zones" rows={4} className="in" defaultValue={s.zones.map((z) => `${z.nameZh} | ${z.nameEn} | ${z.postcodes.join(",")} | ${z.feeCents / 100}`).join("\n")} /></label>
          <label style={{ gridColumn: "1/-1" }}>菜单上方的提示（中文）<input name="noticeZh" defaultValue={s.noticeZh} /></label>
          <label style={{ gridColumn: "1/-1" }}>菜单上方的提示（英文）<input name="noticeEn" defaultValue={s.noticeEn} /></label>
          <button className="btn sea">保存规则</button>
        </form>

        <h2 style={{ marginTop: 28 }}>登录密码</h2>
        <p className="note">每个人一个密码，6 到 8 位数字。改完后，那个人下次登录就用新密码。</p>
        {people.map((m) => (
          <form action={actPin} className="rowform" key={m.id} style={{ marginTop: 8 }}>{back}<input type="hidden" name="staffId" value={m.id} />
            <label>{m.name}（{ROLE_ZH[m.role]}）的新密码<input name="pin" type="password" inputMode="numeric" pattern="\d{6,8}" autoComplete="new-password" required /></label>
            <button className="btn sm">改密码</button>
          </form>
        ))}
      </>}
    </>
  );
}
