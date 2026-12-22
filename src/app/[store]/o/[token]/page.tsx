import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { getStore } from "@/core/catalog";
import { expireHolds } from "@/core/orders";
import { getOrderByToken } from "@/core/reports";
import { formatMoney } from "@/core/money";
import { isTestMode } from "@/payments/webhook";
import { fmtDate, fmtTime, pick, tr, type Key } from "@/i18n";
import { payAgain } from "../../actions";
import Refresher from "./Refresher";

export const dynamic = "force-dynamic";

export default async function OrderPage({ params }: PageProps<"/[store]/o/[token]">) {
  const { store: slug, token } = await params;
  const db = await getDb();
  const store = await getStore(db, slug);
  if (!store) notFound();
  await expireHolds(db);
  const o = await getOrderByToken(db, store.id, token);
  if (!o) notFound();
  const lang = o.lang;
  const t = tr(lang);
  const s = store.settings;
  const money = (c: number) => formatMoney(c, s.currency);
  const owed = o.owedCents;
  const tone = ["confirmed", "ready", "out_for_delivery", "completed"].includes(o.status) ? "ok"
    : ["cancelled", "expired", "refund_due"].includes(o.status) ? "bad" : "warn";
  const waiting = o.status === "pending_payment" || o.status === "pending_confirm";
  const menuUrl = `/${slug}${lang === "en" ? "?lang=en" : ""}`;
  const wa = s.whatsapp ? `https://wa.me/${s.whatsapp}?text=${encodeURIComponent(`${t("order")} ${o.code}`)}` : null;
  return (
    <>
      {isTestMode() && <div className="testbar">{t("testMode")}</div>}
      <div className="top"><b>{pick(lang, store.nameZh, store.nameEn)}</b><a href={menuUrl}>{t("back")}</a></div>
      <main className="wrap" style={{ maxWidth: 620 }}>
        {waiting && <Refresher everyMs={5000} />}
        <h1>{t("order")} {o.code}</h1>
        <div className={`status ${tone}`}>{t(("st_" + o.status) as Key)}</div>
        {o.status === "pending_payment" && (
          <>
            {o.payUrl ? <a className="btn pri block" href={o.payUrl}>{t("payNow")} {money(owed)}</a>
              : <form action={payAgain.bind(null, slug, token)}><button className="btn pri block">{t("payRetry")} {money(owed)}</button></form>}
            {o.holdExpiresAt && <p className="note" style={{ marginTop: 8 }}>{t("holdUntil", { time: fmtTime(o.holdExpiresAt, s.timezone) })}</p>}
          </>
        )}
        {o.status === "pending_confirm" && <p className="note">{t("payCashSub")}</p>}
        <div className="panel">
          <div className="sum"><span>{t(o.fulfil === "delivery" ? "delivery" : "pickup")}</span><b>{fmtDate(lang, o.fulfilDate)} · {o.slot}</b></div>
          <div className="sum"><span>{t("name")}</span><span>{o.customerName} · +{o.customerPhone}</span></div>
          {o.fulfil === "delivery" && <div className="sum"><span>{t("address")}</span><span style={{ textAlign: "right" }}>{o.addressDetail && <>{o.addressDetail}<br /></>}{o.address}{o.address.includes(o.postcode) ? "" : ` ${o.postcode}`}</span></div>}
          {o.note && <div className="sum"><span>{t("note")}</span><span>{o.note}</span></div>}
        </div>
        <div className="panel">
          <h3>{t("items")}</h3>
          {o.items.map((i) => (
            <div className="line flat" key={i.id}>
              <div>{pick(lang, i.nameZh, i.nameEn)} × {i.qty}
                {i.options.length > 0 && <div className="note">{i.options.map((c) => pick(lang, c.nameZh, c.nameEn)).join(", ")}</div>}
              </div>
              <b>{money(i.unitCents * i.qty)}</b>
            </div>
          ))}
          {o.fulfil === "delivery" && <div className="sum" style={{ marginTop: 8 }}><span>{t("deliveryFee")}</span><span>{o.deliveryFeeCents ? money(o.deliveryFeeCents) : t("free")}</span></div>}
          <div className="sum big"><span>{t("total")}</span><span>{money(o.totalCents)}</span></div>
          <div className="sum"><span>{t("paid")}</span><span>{money(o.paidCents + o.refundedCents)}</span></div>
          {o.refundedCents > 0 && <div className="sum"><span>{t("refunded")}</span><span>{money(o.refundedCents)}</span></div>}
          {owed > 0 && !["cancelled", "expired"].includes(o.status) && (
            <div className="sum"><span>{t("toPay")} ({t(o.payMethod === "cash" ? "payCash" : "payOnline")})</span><b>{money(owed)}</b></div>
          )}
        </div>
        <p className="note" style={{ marginTop: 14 }}>{t("keepLink")}</p>
        {o.fulfil === "delivery" && <p className="note" style={{ marginTop: 8 }}>{t("ruleFail")}</p>}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 16 }}>
          {wa && <a className="btn" href={wa}>{t("askStore")}</a>}
          <a className="btn" href={`/${slug}?again=${token}${lang === "en" ? "&lang=en" : ""}`}>{t("orderAgain")}</a>
        </div>
      </main>
    </>
  );
}
