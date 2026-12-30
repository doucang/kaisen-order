import type { OrderView } from "@/core/reports";
import { formatMoney } from "@/core/money";
import { fmtDate } from "@/i18n";
import ConfirmButton from "../lib/ConfirmButton";
import { actAdvance, actBook, actCancel, actConfirm, actCourierCancel, actCourierTip, actPretendDriver, actQrConfirm, actRefund, actReschedule } from "./actions";
import { CHANNEL_ZH, COURIER_ZH, STATUS_TONE, STATUS_ZH, VEHICLE_ZH } from "./labels";

export interface CourierUi { vehicles: string[]; vehicle: string; test: boolean; pretend: boolean; liveCars: boolean; now: number; today: string; cash: boolean; slots: { pickup: string[]; delivery: string[] } }

/** Shown while no real driver can come: what to press to see the rest of the journey. */
const PRETEND: Record<string, [string, string][]> = {
  assigning: [["on_going", "司机接单"], ["expired", "没有司机接单"]],
  on_going: [["picked_up", "司机取到货"], ["rejected", "司机退单"]],
  picked_up: [["completed", "送到客人手上"]],
};

export default function OrderCard({ o, back, currency, courier }: { o: OrderView; back: string; currency: string; courier: CourierUi }) {
  const money = (c: number) => formatMoney(c, currency);
  const owed = o.owedCents;
  const hidden = (<><input type="hidden" name="orderId" value={o.id} /><input type="hidden" name="back" value={back} /></>);
  const advance = (to: string, label: string, { cash = false, pri = true } = {}) => (
    <form action={actAdvance}>{hidden}<input type="hidden" name="to" value={to} />{cash && <input type="hidden" name="cash" value="1" />}
      <button className={`btn block ${pri ? "pri" : ""}`}>{label}</button></form>
  );
  const done = owed > 0 ? advance("completed", `收到现金 ${money(owed)}，完成`, { cash: true }) : advance("completed", o.fulfil === "delivery" ? "已送达" : "客人已取");
  // A pinned order navigates to the pin; a typed address can only be searched as text.
  const pinned = o.lat != null && o.lng != null;
  const text = encodeURIComponent(`${o.address} ${o.postcode}`);
  const gmaps = pinned ? `https://www.google.com/maps/search/?api=1&query=${o.lat},${o.lng}` : `https://www.google.com/maps/search/?api=1&query=${text}`;

  const delivery = o.fulfil === "delivery";
  const byQr = o.payMethod === "qr";
  const qrWait = byQr && (o.status === "pending_payment" || (o.status === "expired" && o.paidCents === 0));
  const c = o.courier;
  const live = !!c && ["assigning", "on_going", "picked_up"].includes(c.status);
  const failed = !!c && ["canceled", "rejected", "expired"].includes(c.status);
  const waitedMin = c ? Math.max(0, Math.floor((courier.now - new Date(c.createdAt).getTime()) / 60_000)) : 0;
  // A practice order must not bring a real driver.
  const practice = o.mockPaid && courier.liveCars;
  const canCall = delivery && !live && !practice && (o.status === "confirmed" || o.status === "ready");
  const trouble = delivery && o.status === "ready" && failed;
  const slow = live && c!.status === "assigning" && waitedMin >= 10;
  // A driver arrives within minutes. For an order due another day the button asks first.
  const early = o.fulfilDate !== courier.today;
  const unrefunded = o.status === "cancelled" && o.paidCents > 0;
  const call = (label: string) => (
    <form action={actBook} className="callrow">{hidden}
      <select name="serviceType" defaultValue={courier.vehicle} aria-label="车型">
        {courier.vehicles.map((v) => <option key={v} value={v}>{VEHICLE_ZH[v] ?? v}</option>)}
      </select>
      {early ? <><input type="hidden" name="early" value="1" />
        <ConfirmButton className="btn" ask={`${o.code} 的送货日是 ${fmtDate("zh", o.fulfilDate)}，不是今天。现在叫车，司机几分钟内就会来。确定现在叫吗？`}>{label}（送货日 {fmtDate("zh", o.fulfilDate)}）</ConfirmButton></>
        : <button className="btn pri">{label}</button>}
    </form>
  );
  return (
    <article className={`ocard ${o.status === "pending_confirm" || o.qrClaimed || o.status === "refund_due" || trouble || slow || unrefunded ? "alert" : ""}`}>
      <header>
        <b>{o.code}</b>
        <span className={`tag ${o.qrClaimed ? "red" : STATUS_TONE[o.status] ?? ""}`}>{o.qrClaimed ? "客人说已付，待核对" : byQr && o.status === "pending_payment" ? "等客人扫码付款" : STATUS_ZH[o.status]}</span>
        <span className="tag">{CHANNEL_ZH[o.channel]}</span>
      </header>
      <div><b>{delivery ? "配送" : "自取"}</b> · {fmtDate("zh", o.fulfilDate)} · {o.slot}</div>
      <div>{o.customerName} · +{o.customerPhone}{o.noShowCount > 0 && <span className="tag red" style={{ marginLeft: 6 }}>没来过 {o.noShowCount} 次</span>}</div>
      {delivery && <>
        {o.addressDetail && <div><b>{o.addressDetail}</b></div>}
        <div className="note">{o.address}{o.address.includes(o.postcode) ? "" : ` ${o.postcode}`} {pinned ? <span className="tag ok">地图已定位</span> : <span className="tag red">没有定位，叫不了车</span>}
          {o.distanceM != null && <> · 约 {(o.distanceM / 1000).toFixed(1)} 公里</>}</div>
      </>}
      <div style={{ marginTop: 6 }}>
        {o.items.map((i) => (
          <div key={i.id}>{i.nameZh} × <b>{i.qty}</b>{i.options.length > 0 && <span className="note">（{i.options.map((x) => x.nameZh).join("、")}）</span>}</div>
        ))}
      </div>
      {o.note && <div className="note">备注：{o.note}</div>}
      <div style={{ marginTop: 6 }}>
        合计 <b>{money(o.totalCents)}</b>{delivery && <span className="note">（含运费 {money(o.deliveryFeeCents)}）</span>} · {o.refundedCents > 0 && <span className="tag">已退 {money(o.refundedCents)}</span>} {o.mockPaid && <span className="tag red">模拟付款，没有真收钱</span>} {owed === 0 ? <span className="tag ok">已付清</span>
          : <span className="tag warn">{o.payMethod === "cash" ? "现金" : byQr ? "扫码" : "线上"}待收 {money(owed)}</span>}
      </div>
      {byQr && o.qrReceipt && !qrWait && <div><a className="link" href={`/admin/receipt/${o.qrReceipt}`} target="_blank" rel="noreferrer">看付款截图</a></div>}
      {o.paidCents > o.totalCents && <div><span className="tag red">多收了 {money(o.paidCents - o.totalCents)}，请退款</span></div>}
      {unrefunded && <div className="courier bad"><b>这张单已取消，还有 {money(o.paidCents)} 没退给客人。</b><div className="note">在下面“取消、退款”里退。退清后这张单才会从这里消失。</div></div>}

      {delivery && c && (
        <div className={`courier ${failed ? "bad" : c.status === "completed" ? "" : "on"}`}>
          <div>
            <b>{COURIER_ZH[c.status] ?? c.status}</b>
            {c.status === "assigning" && <> · 已等 {waitedMin} 分钟</>}
            <span className="note"> · {VEHICLE_ZH[c.serviceType] ?? c.serviceType} · {c.tipCents > 0 ? <>车费 {money(c.feeCents)} 加小费 {money(c.tipCents)}，共 {money(c.feeCents + c.tipCents)}</> : <>车费 {money(c.feeCents)}</>}</span>
          </div>
          {c.driverName && <div>司机 {c.driverName}{c.driverPlate && <> · {c.driverPlate}</>}{c.driverPhone && <> · <a href={`tel:${c.driverPhone.startsWith("+") ? "" : "+"}${c.driverPhone}`}>{c.driverPhone}</a></>}</div>}
          {failed && o.status === "ready" && <div className="note">这一趟没有成。东西还在店里的话，请重新叫车。</div>}
          {slow && <div className="note">等得有点久了。可以加一点小费，司机会更愿意接。</div>}
          <div className="links">
            {c.shareLink && live && !courier.test && <a className="btn sm" href={c.shareLink} target="_blank" rel="noreferrer">看司机位置</a>}
            {c.status === "assigning" && [200, 500].map((add) => (
              <form action={actCourierTip} key={add}>{hidden}<input type="hidden" name="tip" value={(c.tipCents + add) / 100} />
                <button className="btn sm">加 {money(add)} 小费</button></form>
            ))}
            {live && c.status !== "picked_up" && (
              <form action={actCourierCancel}>{hidden}<ConfirmButton className="btn sm" ask={`确定取消 ${o.code} 这一趟叫车吗？司机接单超过 5 分钟后可能取消不了。`}>取消叫车</ConfirmButton></form>
            )}
          </div>
          {courier.pretend && live && PRETEND[c.status] && (
            <div className="pretend">
              <div className="note"><b>演示用：</b>测试环境没有真司机，按下面的按钮模拟，客人的订单页会跟着变。正式接通后这一块会消失。</div>
              <div className="links">
                {PRETEND[c.status].map(([to, label], i) => (
                  <form action={actPretendDriver} key={to}>{hidden}<input type="hidden" name="status" value={to} />
                    <button className={`btn sm ${i === 0 ? "sea" : ""}`}>模拟：{label}</button></form>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <div className="links">
        <a className="btn sm" href={`tel:+${o.customerPhone}`}>打电话</a>
        <a className="btn sm" href={`https://wa.me/${o.customerPhone}`}>WhatsApp</a>
        {delivery && <a className="btn sm" href={gmaps}>在地图上看</a>}
      </div>
      <div className="acts">
        {qrWait && (
          <div className={`courier ${o.qrClaimed ? "bad" : ""}`} style={{ gridColumn: "1/-1" }}>
            <b>{o.qrClaimed ? `客人说已经扫码付了 ${money(o.totalCents)}。` : o.status === "expired" ? "这张单超时没付，已经取消。" : "客人还没说付款。"}</b>
            <div className="note">打开店里收款户口的银行 App，看到这一笔 {money(o.totalCents)} 真的到账了（备注应该是 {o.code}），再按下面的按钮。客人发来的截图不算数。{o.status === "expired" && "如果钱其实到了，按确认会把这张单恢复。"}</div>
            {o.qrReceipt ? (
              // eslint-disable-next-line @next/next/no-img-element
              <a href={`/admin/receipt/${o.qrReceipt}`} target="_blank" rel="noreferrer" className="receipt"><img src={`/admin/receipt/${o.qrReceipt}`} alt="客人传的付款截图" loading="lazy" /><span>客人传的付款截图，点开看大图。截图可以造假，只当线索。</span></a>
            ) : o.qrClaimed && <div className="note"><b>客人没有传付款截图。</b></div>}
            <form action={actQrConfirm} style={{ marginTop: 8 }}>{hidden}<ConfirmButton className={`btn block ${o.qrClaimed ? "pri" : ""}`} ask={`确定已经在银行 App 里看到 ${o.code} 的 ${money(o.totalCents)} 到账了吗？确认后这张单就订上了。`}>已核对到账 {money(o.totalCents)}，确认订单</ConfirmButton></form>
            {o.status === "pending_payment" && <div className="note" style={{ marginTop: 6 }}>没收到钱，就在下面“取消、退款”里取消订单。</div>}
          </div>
        )}
        {o.status === "pending_confirm" && <form action={actConfirm}>{hidden}<button className="btn pri block">联系过了，确认订单（占名额）</button></form>}
        {o.status === "confirmed" && !delivery && advance("ready", "备好了")}
        {canCall && pinned && call(o.status === "confirmed" ? "备好了，叫车" : failed ? "重新叫车" : c?.status === "returned" ? "再送一次，叫车" : "叫车")}
        {practice && delivery && ["confirmed", "ready"].includes(o.status) && <p className="note">这是试用时模拟付款的单，没有真收到钱，所以不能叫真车。不用了可以在下面取消。</p>}
        {o.status === "confirmed" && delivery && !live && !practice && advance("ready", "备好了，晚点再叫车", { pri: false })}
        {o.status === "ready" && !delivery && done}
      </div>
      {delivery && ["ready", "out_for_delivery"].includes(o.status) && (
        <details>
          <summary>不经 Lalamove 处理</summary>
          <p className="note">叫不到车、自己送，或者系统没有自动更新时才用。</p>
          <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
            {o.status === "ready" && !live && advance("out_for_delivery", "自己送，已出发", { pri: false })}
            {o.status === "ready" && !live && advance("completed", "客人改成到店取，已取走", { pri: false })}
            {o.status === "out_for_delivery" && advance("completed", "已送达", { pri: false })}
            {o.status === "out_for_delivery" && advance("ready", "送不到，东西已回到店里", { pri: false })}
          </div>
        </details>
      )}
      {["confirmed", "ready"].includes(o.status) && !live && (
        <details>
          <summary>改时间</summary>
          <p className="note">先和客人说好再改。改了以后客人的订单页会跟着变，备货单也会挪到新的那一天。</p>
          <form action={actReschedule} className="rowform" style={{ marginTop: 8 }}>{hidden}
            <label>改到哪天<input name="fulfilDate" type="date" min={courier.today} defaultValue={o.fulfilDate < courier.today ? courier.today : o.fulfilDate} required /></label>
            <label>时段<select name="slot" defaultValue={o.slot}>
              {[...new Set([...(delivery ? courier.slots.delivery : courier.slots.pickup)])].map((x) => <option key={x} value={x}>{x}</option>)}
            </select></label>
            <button className="btn sm">改时间</button>
          </form>
        </details>
      )}
      <details open={unrefunded || o.status === "refund_due"}>
        <summary>取消、退款</summary>
        {["pending_confirm", "pending_payment", "confirmed", "ready", "out_for_delivery"].includes(o.status) && (
          <div style={{ display: "grid", gap: 8, gridTemplateColumns: "1fr 1fr" }}>
            <form action={actCancel}>{hidden}<ConfirmButton className="btn sm block" ask={`确定取消 ${o.code}（${o.customerName}）吗？${live ? "已经叫的车也会一起取消。" : ""}`}>取消订单</ConfirmButton></form>
            <form action={actCancel}>{hidden}<input type="hidden" name="noShow" value="1" /><ConfirmButton className="btn sm block" ask={`确定把 ${o.code} 记为客人没来并取消吗？`}>客人没来，取消并记一次</ConfirmButton></form>
          </div>
        )}
        {o.paidCents > 0 && (
          <form action={actRefund} className="rowform" style={{ marginTop: 10 }}>{hidden}
            <label>退多少（{currency}）<input name="amount" type="number" step="0.01" min="0.01" max={o.paidCents / 100} defaultValue={o.paidCents / 100} required /></label>
            <label>怎么退<select name="mode" defaultValue={o.payMethod === "online" ? "original" : byQr ? "transfer" : "cash"}>
              {byQr ? <option value="transfer">店里已经转账退回（先转，再记）</option> : <option value="original">原路退回</option>}{(courier.cash || o.payMethod === "cash") && <option value="cash">退现金</option>}<option value="credit">记作店内余额</option>
            </select></label>
            <label>原因<input name="reason" required /></label>
            <ConfirmButton className="btn sm" ask={`确定给 ${o.code} 退款吗？`}>退款</ConfirmButton>
          </form>
        )}
      </details>
    </article>
  );
}
