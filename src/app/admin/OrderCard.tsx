import type { OrderView } from "@/core/reports";
import { formatMoney } from "@/core/money";
import { fmtDate } from "@/i18n";
import ConfirmButton from "../lib/ConfirmButton";
import { actAdvance, actCancel, actConfirm, actRefund } from "./actions";
import { CHANNEL_ZH, STATUS_TONE, STATUS_ZH } from "./labels";

export default function OrderCard({ o, back, currency, driver = false }: { o: OrderView; back: string; currency: string; driver?: boolean }) {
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
  const waze = pinned ? `https://waze.com/ul?ll=${o.lat},${o.lng}&navigate=yes` : `https://waze.com/ul?q=${text}&navigate=yes`;
  const gmaps = pinned ? `https://www.google.com/maps/dir/?api=1&destination=${o.lat},${o.lng}` : `https://www.google.com/maps/dir/?api=1&destination=${text}`;
  return (
    <article className={`ocard ${o.status === "pending_confirm" || o.status === "refund_due" ? "alert" : ""}`}>
      <header>
        <b>{o.code}</b>
        <span className={`tag ${STATUS_TONE[o.status] ?? ""}`}>{STATUS_ZH[o.status]}</span>
        <span className="tag">{CHANNEL_ZH[o.channel]}</span>
      </header>
      <div><b>{o.fulfil === "delivery" ? "配送" : "自取"}</b> · {fmtDate("zh", o.fulfilDate)} · {o.slot}</div>
      <div>{o.customerName} · +{o.customerPhone}{o.noShowCount > 0 && <span className="tag red" style={{ marginLeft: 6 }}>没来过 {o.noShowCount} 次</span>}</div>
      {o.fulfil === "delivery" && <>
        {o.addressDetail && <div><b>{o.addressDetail}</b></div>}
        <div className="note">{o.address}{o.address.includes(o.postcode) ? "" : ` ${o.postcode}`} {pinned ? <span className="tag ok">地图已定位</span> : <span className="tag">手填地址</span>}</div>
      </>}
      <div style={{ marginTop: 6 }}>
        {o.items.map((i) => (
          <div key={i.id}>{i.nameZh} × <b>{i.qty}</b>{i.options.length > 0 && <span className="note">（{i.options.map((c) => c.nameZh).join("、")}）</span>}</div>
        ))}
      </div>
      {o.note && <div className="note">备注：{o.note}</div>}
      <div style={{ marginTop: 6 }}>
        合计 <b>{money(o.totalCents)}</b> · {o.refundedCents > 0 && <span className="tag">已退 {money(o.refundedCents)}</span>} {owed === 0 ? <span className="tag ok">已付清</span>
          : <span className="tag warn">{o.payMethod === "cash" ? "现金" : "线上"}待收 {money(owed)}</span>}
      </div>
      {o.paidCents > o.totalCents && <div><span className="tag red">多收了 {money(o.paidCents - o.totalCents)}，请退款</span></div>}
      <div className="links">
        <a className="btn sm" href={`tel:+${o.customerPhone}`}>打电话</a>
        <a className="btn sm" href={`https://wa.me/${o.customerPhone}`}>WhatsApp</a>
        {o.fulfil === "delivery" && <>
          <a className="btn sm" href={waze}>Waze</a>
          <a className="btn sm" href={gmaps}>Google 地图</a>
        </>}
      </div>
      <div className="acts">
        {!driver && o.status === "pending_confirm" && <form action={actConfirm}>{hidden}<button className="btn pri block">联系过了，确认订单（占名额）</button></form>}
        {!driver && o.status === "confirmed" && advance("ready", "备好了")}
        {o.status === "ready" && (o.fulfil === "delivery" ? advance("out_for_delivery", driver ? "取货出发" : "交给司机") : !driver && done)}
        {o.status === "out_for_delivery" && <>{done}{advance("ready", "送不到，带回店里", { pri: false })}</>}
      </div>
      {!driver && (
        <details>
          <summary>取消、退款</summary>
          {["pending_confirm", "pending_payment", "confirmed", "ready", "out_for_delivery"].includes(o.status) && (
            <div style={{ display: "grid", gap: 8, gridTemplateColumns: "1fr 1fr" }}>
              <form action={actCancel}>{hidden}<ConfirmButton className="btn sm block" ask={`确定取消 ${o.code}（${o.customerName}）吗？`}>取消订单</ConfirmButton></form>
              <form action={actCancel}>{hidden}<input type="hidden" name="noShow" value="1" /><ConfirmButton className="btn sm block" ask={`确定把 ${o.code} 记为客人没来并取消吗？`}>客人没来，取消并记一次</ConfirmButton></form>
            </div>
          )}
          {o.paidCents > 0 && (
            <form action={actRefund} className="rowform" style={{ marginTop: 10 }}>{hidden}
              <label>退多少（{currency}）<input name="amount" type="number" step="0.01" min="0.01" max={o.paidCents / 100} defaultValue={o.paidCents / 100} required /></label>
              <label>怎么退<select name="mode" defaultValue={o.payMethod === "online" ? "original" : "cash"}>
                <option value="original">原路退回</option><option value="cash">退现金</option><option value="credit">记作店内余额</option>
              </select></label>
              <label>原因<input name="reason" required /></label>
              <ConfirmButton className="btn sm" ask={`确定给 ${o.code} 退款吗？`}>退款</ConfirmButton>
            </form>
          )}
          {o.paidCents > 0 && ["cancelled"].includes(o.status) && <p className="note">这张单已取消，但还有 {money(o.paidCents)} 没退。</p>}
        </details>
      )}
    </article>
  );
}
