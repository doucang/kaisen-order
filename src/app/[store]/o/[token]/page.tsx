import { BrandName } from "../../../lib/Brand";
import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { getStore } from "@/core/catalog";
import { expireHolds } from "@/core/orders";
import { getOrderByToken } from "@/core/reports";
import { formatMoney } from "@/core/money";
import { isTestMode } from "@/payments/webhook";
import { isCourierTest } from "@/delivery";
import { deliveryConf } from "@/core/courier";
import { fmtDate, fmtTime, pick, tr, type Key } from "@/i18n";
import { payAgain, saidPaid } from "../../actions";
import Refresher from "./Refresher";
import ReceiptUpload from "./ReceiptUpload";
import { RememberOrder } from "../../MyOrders";

export const dynamic = "force-dynamic";
// An order page is private to whoever holds its link.
export const metadata = { title: "订单 · Order", robots: { index: false, follow: false } };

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
  const testCourier = isCourierTest();
  const tone = ["confirmed", "ready", "out_for_delivery", "completed"].includes(o.status) ? "ok"
    : ["cancelled", "expired", "refund_due"].includes(o.status) ? "bad" : "warn";
  const byQr = o.payMethod === "qr";
  const qr = s.payQr;
  const shotTexts = { sending: t("qrSending"), tooBig: t("qrTooBig"), badImage: t("qrBadImage"), slow: t("qrSlow"), late: t("qrLate"), fail: t("qrFail") };
  const waiting = o.status === "pending_payment" || o.status === "pending_confirm";
  const delivery = o.fulfil === "delivery";
  const moving = ["confirmed", "ready", "out_for_delivery"].includes(o.status);
  // Where a courier delivery stands, in the customer's words.
  const c = o.courier;
  const cLive = !!c && ["assigning", "on_going", "picked_up"].includes(c.status);
  const stage: Key = o.status === "completed" ? "dl_completed"
    : o.status === "out_for_delivery" ? "dl_picked_up"
    : o.status === "ready" ? (cLive && c!.status === "on_going" ? "dl_on_going" : c?.status === "returned" ? "dl_returned" : "dl_assigning")
    : cLive ? (c!.status === "on_going" ? "dl_on_going" : "dl_assigning") : "dl_confirmed";
  const step = o.status === "completed" ? 4 : o.status === "out_for_delivery" ? 3 : o.status === "ready" ? 2 : 1;
  const driverTel = c?.driverPhone ? (c.driverPhone.startsWith("+") ? c.driverPhone : "+" + c.driverPhone) : "";
  const menuUrl = `/${slug}${lang === "en" ? "?lang=en" : ""}`;
  const wa = s.whatsapp ? `https://wa.me/${s.whatsapp}?text=${encodeURIComponent(`${t("order")} ${o.code}`)}` : null;
  return (
    <>
      {isTestMode() && !byQr && <div className="testbar">{t("testMode")}</div>}
      <div className="top"><BrandName nameZh={store.nameZh} name={pick(lang, store.nameZh, store.nameEn)} /><a href={menuUrl}>{t("back")}</a></div>
      <main className="wrap" style={{ maxWidth: 620 }}>
        <RememberOrder slug={slug} url={`/${slug}/o/${token}`} code={o.code} />
        {waiting && <Refresher everyMs={5000} />}
        {!waiting && moving && <Refresher everyMs={delivery ? 15000 : 60000} />}
        <h1>{t("order")} {o.code}</h1>
        <div className={`status ${tone}`}>{t(o.status === "pending_payment" && o.qrClaimed ? "st_qr_checking" : ("st_" + o.status) as Key)}</div>
        {o.status === "pending_payment" && byQr && (
          <div className="panel payqr">
            <h3>{t("qrTitle")}</h3>
            <div className="sum big"><span>{t("qrAmount")}</span><span>{money(owed)}</span></div>
            <div className="sum"><span>{t("qrRef")}</span><b>{o.code}</b></div>
            {qr?.payee && <div className="sum"><span>{t("qrPayee")}</span><b>{qr.payee}</b></div>}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {qr?.image && <img className="qrimg" src={qr.image} alt={t("qrTitle")} width={280} height={280} />}
            <p className="note">{t("qrHow")}</p>
            <p className="note"><b>{t("qrReal")}</b></p>
            {o.qrClaimed ? (
              <>
                <p className="note" role="status" style={{ marginTop: 8 }}><b>{t("qrChecking")}</b></p>
                <p className="note">{t(o.qrReceipt ? "qrGot" : "qrNoShot")}</p>
                <ReceiptUpload store={slug} token={token} primary={!o.qrReceipt} texts={{ ...shotTexts, pick: t(o.qrReceipt ? "qrSwap" : "qrAddShot") }} />
              </>
            ) : (
              <>
                <p className="note" style={{ marginTop: 8 }}>{t("qrAfter")}</p>
                <ReceiptUpload store={slug} token={token} primary texts={{ ...shotTexts, pick: t("qrUpload") }} />
                <form action={saidPaid.bind(null, slug, token)} style={{ marginTop: 8 }}><button className="link">{t("qrSaidPaid")}</button></form>
                {o.holdExpiresAt && <p className="note" style={{ marginTop: 8 }}>{t("holdUntil", { time: fmtTime(o.holdExpiresAt, s.timezone) })}</p>}
              </>
            )}
          </div>
        )}
        {o.status === "pending_payment" && !byQr && (
          <>
            {o.payUrl ? <a className="btn pri block" href={o.payUrl}>{t("payNow")} {money(owed)}</a>
              : <form action={payAgain.bind(null, slug, token)}><button className="btn pri block">{t("payRetry")} {money(owed)}</button></form>}
            {o.holdExpiresAt && <p className="note" style={{ marginTop: 8 }}>{t("holdUntil", { time: fmtTime(o.holdExpiresAt, s.timezone) })}</p>}
          </>
        )}
        {o.status === "pending_confirm" && <p className="note">{t("payCashSub")}</p>}
        {delivery && (moving || o.status === "completed") && (
          <div className="panel track">
            <ol className="steps" aria-label={t("dl_progress")}>
              {(["dl_s1", "dl_s2", "dl_s3", "dl_s4"] as Key[]).map((k, i) => <li key={k} className={i + 1 < step ? "done" : i + 1 === step ? "now" : ""}>{t(k)}</li>)}
            </ol>
            <p><b>{t(stage)}</b></p>
            {cLive && c!.driverName && (
              <p className="note">{t("dl_driver")} {c!.driverName}{c!.driverPlate && <> · {c!.driverPlate}</>}</p>
            )}
            {cLive && c!.status !== "assigning" && (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                {c!.shareLink && !testCourier && <a className="btn sm" href={c!.shareLink} target="_blank" rel="noreferrer">{t("dl_track")}</a>}
                {driverTel && <a className="btn sm" href={`tel:${driverTel}`}>{t("dl_call")}</a>}
              </div>
            )}
          </div>
        )}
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
            <div className="sum"><span>{t("toPay")} ({t(o.payMethod === "cash" ? "payCash" : byQr ? "payQr" : "payOnline")})</span><b>{money(owed)}</b></div>
          )}
        </div>
        <p className="note" style={{ marginTop: 14 }}>{t("keepLink")}</p>
        {delivery && <p className="note" style={{ marginTop: 8 }}>{t(deliveryConf(s).pricing === "quote" ? "ruleFailCourier" : "ruleFail")}</p>}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 16 }}>
          {wa && <a className="btn" href={wa}>{t("askStore")}</a>}
          <a className="btn" href={`/${slug}?again=${token}${lang === "en" ? "&lang=en" : ""}`}>{t("orderAgain")}</a>
        </div>
      </main>
    </>
  );
}
