"use client";
import { useMemo, useState, useTransition } from "react";
import type { Menu, MenuProduct } from "@/core/catalog";
import type { Lang, Zone } from "@/core/types";
import { formatMoney } from "@/core/money";
import { errorText, fmtDate, fmtDateTime, pick, tr } from "@/i18n";
import { submitOrder } from "./actions";

type Mode = "sameday" | "preorder";
interface Line { key: string; productId: number; qty: number; options: { groupId: string; choiceId: string }[] }

function findZone(zones: Zone[], postcode: string): Zone | undefined {
  const pc = postcode.trim();
  if (pc.length < 5) return undefined;
  return zones.find((z) => z.postcodes.some((p) => (p.endsWith("*") ? pc.startsWith(p.slice(0, -1)) : p === pc)));
}

export default function Shop({ menu, lang }: { menu: Menu; lang: Lang }) {
  const t = tr(lang);
  const s = menu.store.settings;
  const money = (c: number) => formatMoney(c, s.currency);
  const sdOpen = menu.sameday.state === "open";
  const [mode, setMode] = useState<Mode>(sdOpen || !menu.preorder ? "sameday" : "preorder");
  const [carts, setCarts] = useState<Record<Mode, Line[]>>({ sameday: [], preorder: [] });
  const [choosing, setChoosing] = useState<MenuProduct | null>(null);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [fulfil, setFulfil] = useState<"pickup" | "delivery">("pickup");
  const [date, setDate] = useState(menu.preorder?.fulfilDates[0] ?? "");
  const [slot, setSlot] = useState("");
  const [f, setF] = useState({ name: "", phone: "", address: "", postcode: "", note: "" });
  const [pay, setPay] = useState<"online" | "cash">("online");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();

  const products = useMemo(() => (mode === "sameday" ? menu.sameday.products : menu.preorder?.products ?? []), [mode, menu]);
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const cart = carts[mode].filter((l) => byId.has(l.productId));
  const setCart = (fn: (c: Line[]) => Line[]) => setCarts((all) => ({ ...all, [mode]: fn(all[mode]) }));
  const inCart = (id: number) => cart.filter((l) => l.productId === id).reduce((n, l) => n + l.qty, 0);
  const canAdd = (p: MenuProduct) => (mode === "sameday" ? sdOpen : true) && (p.left == null || inCart(p.id) < p.left);

  const unit = (l: Line) => {
    const p = byId.get(l.productId)!;
    return p.priceCents + l.options.reduce((sum, o) =>
      sum + (p.options.find((g) => g.id === o.groupId)?.choices.find((c) => c.id === o.choiceId)?.priceCents ?? 0), 0);
  };
  const add = (p: MenuProduct, options: Line["options"]) => {
    const key = p.id + ":" + options.map((o) => o.groupId + "=" + o.choiceId).sort().join(",");
    setCart((c) => c.some((l) => l.key === key)
      ? c.map((l) => (l.key === key ? { ...l, qty: l.qty + 1 } : l))
      : [...c, { key, productId: p.id, qty: 1, options }]);
  };
  const bump = (key: string, d: number) => setCart((c) => c.map((l) => (l.key === key ? { ...l, qty: l.qty + d } : l)).filter((l) => l.qty > 0));

  const day = mode === "sameday" ? menu.today : date;
  const allSlots = fulfil === "pickup" ? s.pickupSlots : s.deliverySlots;
  const cap = fulfil === "pickup" ? s.pickupSlotCapacity : s.deliverySlotCapacity;
  const slotOk = (x: string) => mode === "sameday"
    ? (fulfil === "pickup" ? menu.sameday.pickupSlots : menu.sameday.deliverySlots).includes(x)
    : (menu.slotUsage[`${day}|${fulfil}|${x}`] ?? 0) < cap;
  const chosenSlot = allSlots.includes(slot) && slotOk(slot) ? slot : "";

  const subtotal = cart.reduce((sum, l) => sum + unit(l) * l.qty, 0);
  const zone = fulfil === "delivery" ? findZone(s.zones, f.postcode) : undefined;
  const freeAt = s.freeDeliveryMinCents;
  const fee = fulfil === "delivery" && zone ? (freeAt != null && subtotal >= freeAt ? 0 : zone.feeCents) : 0;
  const total = subtotal + fee;
  const belowMin = fulfil === "delivery" && subtotal < s.deliveryMinCents;
  const cashBlocked = fulfil === "delivery" && total > s.cashDeliveryCapCents;
  const payMethod = cashBlocked ? "online" : pay;
  const ready = cart.length > 0 && chosenSlot && f.name.trim() && f.phone.trim() && !belowMin
    && (fulfil === "pickup" || (f.address.trim() && zone));

  const submit = () => start(async () => {
    setError("");
    const res = await submitOrder(menu.store.slug, {
      channel: mode, batchId: mode === "preorder" ? menu.preorder?.batchId : undefined,
      fulfil, fulfilDate: day, slot: chosenSlot,
      items: cart.map((l) => ({ productId: l.productId, qty: l.qty, options: l.options })),
      name: f.name, phone: f.phone, address: f.address, postcode: f.postcode, note: f.note, payMethod, lang,
    });
    if (res.ok) window.location.href = res.url;
    else setError(errorText(lang, res.code));
  });

  const sdMsg = menu.sameday.state === "paused" ? t("sdPaused")
    : menu.sameday.state === "closed" ? t("sdClosed", { open: s.openTime, close: s.closeTime })
    : menu.sameday.state === "no_slots" ? t("sdNoSlots") : "";
  const input = (k: keyof typeof f, label: string, extra: Record<string, string> = {}) => (
    <label className="field"><span>{label}</span>
      <input value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} {...extra} />
    </label>
  );

  return (
    <main className="wrap">
      <div className="modes">
        <button className="mode" aria-pressed={mode === "sameday"} onClick={() => setMode("sameday")}>
          <b>{t("today")}</b><span>{sdMsg || t("todaySub")}</span>
        </button>
        <button className="mode" aria-pressed={mode === "preorder"} onClick={() => setMode("preorder")}>
          <b>{t("preorder")}</b>
          <span>{menu.preorder
            ? t("preorderSub", { date: fmtDate(lang, menu.preorder.arriveDate), cutoff: fmtDateTime(lang, menu.preorder.cutoffAt, s.timezone) })
            : t("noBatch")}</span>
        </button>
      </div>
      {mode === "sameday" && sdMsg && <p className="banner">{sdMsg}</p>}
      {mode === "preorder" && !menu.preorder && <p className="banner">{t("noBatch")}</p>}
      <p className="note" style={{ marginBottom: 12 }}>{pick(lang, s.noticeZh, s.noticeEn)}</p>

      <div className="checkout">
        <section className="grid">
          {products.map((p) => {
            const n = inCart(p.id);
            const out = p.left != null && p.left <= 0;
            return (
              <article className="card" key={p.id}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {p.image ? <img src={p.image} alt="" loading="lazy" /> : <div className="ph" />}
                <div className="b">
                  <h3>{pick(lang, p.nameZh, p.nameEn)}</h3>
                  <p className="note">{pick(lang, p.descZh, p.descEn)}</p>
                  <div className="row">
                    <span className="price">{money(p.priceCents)}</span>
                    {out ? <span className="tag red">{t("soldOut")}</span>
                      : p.left != null && p.left <= 10 && <span className="tag">{t("left", { n: p.left })}</span>}
                    {!out && (
                      <button className="btn sm sea" disabled={!canAdd(p)}
                        onClick={() => (p.options.length ? (setPicked({}), setChoosing(p)) : add(p, []))}>
                        {p.options.length ? t("choose") : t("add")}{n > 0 ? ` · ${n}` : ""}
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </section>

        <section className="panel" id="checkout" style={{ marginTop: 0 }}>
          <h2>{t("cart")}</h2>
          {cart.length === 0 && <p className="note">{t("cartEmpty")}</p>}
          {cart.map((l) => {
            const p = byId.get(l.productId)!;
            const names = l.options.map((o) => {
              const c = p.options.find((g) => g.id === o.groupId)?.choices.find((x) => x.id === o.choiceId);
              return c ? pick(lang, c.nameZh, c.nameEn) : "";
            }).filter(Boolean).join(", ");
            return (
              <div className="line" key={l.key}>
                <div>{pick(lang, p.nameZh, p.nameEn)}{names && <div className="note">{names}</div>}</div>
                <div className="qty">
                  <button aria-label="-" onClick={() => bump(l.key, -1)}>−</button><span>{l.qty}</span>
                  <button aria-label="+" disabled={!canAdd(p)} onClick={() => bump(l.key, 1)}>+</button>
                </div>
                <b>{money(unit(l) * l.qty)}</b>
              </div>
            );
          })}

          <div className="field"><span>{t("how")}</span>
            <div className="seg">
              {(["pickup", "delivery"] as const).map((x) => (
                <button key={x} className="opt" aria-pressed={fulfil === x} onClick={() => setFulfil(x)}>{t(x)}</button>
              ))}
            </div>
          </div>
          {mode === "preorder" && menu.preorder && (
            <div className="field"><span>{t("date")}</span>
              <div className="seg wrapx">
                {menu.preorder.fulfilDates.map((d) => (
                  <button key={d} className="opt" aria-pressed={date === d} onClick={() => setDate(d)}>{fmtDate(lang, d)}</button>
                ))}
              </div>
            </div>
          )}
          <div className="field"><span>{t("slot")}{mode === "sameday" ? ` · ${fmtDate(lang, menu.today)}` : ""}</span>
            <div className="seg wrapx">
              {allSlots.map((x) => (
                <button key={x} className="opt" disabled={!slotOk(x)} aria-pressed={chosenSlot === x} onClick={() => setSlot(x)}>
                  {x}{!slotOk(x) && <small>{t(mode === "sameday" && (menu.slotUsage[`${day}|${fulfil}|${x}`] ?? 0) < cap ? "slotLate" : "slotFull")}</small>}
                </button>
              ))}
            </div>
          </div>
          {input("name", t("name"), { autoComplete: "name" })}
          {input("phone", t("phone"), { type: "tel", inputMode: "tel", autoComplete: "tel", placeholder: "012 345 6789" })}
          {fulfil === "delivery" && (
            <>
              {input("address", t("address"), { autoComplete: "street-address" })}
              {input("postcode", t("postcode"), { inputMode: "numeric", autoComplete: "postal-code", maxLength: "5" })}
              {f.postcode.trim().length >= 5 && (zone
                ? <p className="note">{t("zoneIs", { zone: pick(lang, zone.nameZh, zone.nameEn) })}</p>
                : <p className="err">{t("zoneNone")}</p>)}
              {belowMin && <p className="err">{t("minDelivery", { amt: money(s.deliveryMinCents) })}</p>}
              {zone && freeAt != null && subtotal < freeAt && <p className="note">{t("freeMore", { amt: money(freeAt - subtotal) })}</p>}
              <p className="note">{t("ruleFail")}</p>
            </>
          )}
          {input("note", t("note"))}

          <div className="field"><span>{t("payHow")}</span>
            <div className="seg">
              <button className="opt" aria-pressed={payMethod === "online"} onClick={() => setPay("online")}>
                {t("payOnline")}<small>{t("payOnlineSub")}</small>
              </button>
              <button className="opt" disabled={cashBlocked} aria-pressed={payMethod === "cash"} onClick={() => setPay("cash")}>
                {t("payCash")}<small>{cashBlocked ? t("cashCap", { amt: money(s.cashDeliveryCapCents) }) : t("payCashSub")}</small>
              </button>
            </div>
          </div>

          <div style={{ marginTop: 14 }}>
            <div className="sum"><span>{t("subtotal")}</span><span>{money(subtotal)}</span></div>
            {fulfil === "delivery" && <div className="sum"><span>{t("deliveryFee")}</span><span>{zone ? (fee === 0 ? t("free") : money(fee)) : "–"}</span></div>}
            <div className="sum big"><span>{t("total")}</span><span>{money(total)}</span></div>
          </div>
          {error && <p className="err" role="alert" style={{ marginTop: 10 }}>{error}</p>}
          <button className="btn pri block" style={{ marginTop: 12 }} disabled={!ready || pending} onClick={submit}>
            {pending ? t("sending") : t(payMethod === "online" ? "placeOnline" : "placeCash", { amt: money(total) })}
          </button>
        </section>
      </div>

      {cart.length > 0 && (
        <div className="bar"><a className="btn pri block" href="#checkout">{t("viewCart")} · {money(total)}</a></div>
      )}

      {choosing && (
        <div className="sheet" onClick={() => setChoosing(null)}>
          <div onClick={(e) => e.stopPropagation()}>
            <h2>{pick(lang, choosing.nameZh, choosing.nameEn)}</h2>
            {choosing.options.map((g) => (
              <div className="field" key={g.id}><span>{pick(lang, g.nameZh, g.nameEn)}</span>
                <div className="seg wrapx">
                  {g.choices.map((c) => {
                    const on = (picked[g.id] ?? []).includes(c.id);
                    return (
                      <button key={c.id} className="opt" aria-pressed={on} onClick={() => setPicked((pk) => {
                        const cur = pk[g.id] ?? [];
                        return { ...pk, [g.id]: on ? cur.filter((x) => x !== c.id) : g.multi ? [...cur, c.id] : [c.id] };
                      })}>
                        {pick(lang, c.nameZh, c.nameEn)}{c.priceCents > 0 && <small>+{money(c.priceCents)}</small>}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
            <button className="btn pri block" style={{ marginTop: 16 }}
              disabled={choosing.options.some((g) => g.required && !(picked[g.id] ?? []).length)}
              onClick={() => {
                add(choosing, Object.entries(picked).flatMap(([groupId, ids]) => ids.map((choiceId) => ({ groupId, choiceId }))));
                setChoosing(null);
              }}>{t("add")}</button>
          </div>
        </div>
      )}
    </main>
  );
}
