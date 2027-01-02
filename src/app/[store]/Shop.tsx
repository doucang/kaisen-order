"use client";
import { hasFromPrice, SIZE_GROUP } from "@/core/sizes";
import { rememberOrder } from "./MyOrders";
import { unstable_isUnrecognizedActionError as isOldPage } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, useTransition } from "react";
import type { Menu, MenuProduct } from "@/core/catalog";
import type { Lang, Zone } from "@/core/types";
import { formatMoney } from "@/core/money";
import { errorText, fmtDate, fmtDateTime, pick, tr, type Key } from "@/i18n";
import AddressPicker, { type MapsConfig } from "../lib/AddressPicker";
import { quoteFee, submitOrder, type FeeResult } from "./actions";

type Mode = "sameday" | "preorder";
type Picked = { groupId: string; choiceId: string }[];
interface Line { key: string; productId: number; qty: number; options: Picked }
export interface Again { channel: Mode; lines: { productId: number; qty: number; options: Picked }[] }
interface Saved {
  carts: Record<Mode, Line[]>;
  contact: { name: string; phone: string; address: string; postcode: string; addressDetail?: string; lat?: number | null; lng?: number | null; placeId?: string };
  fulfil: "pickup" | "delivery";
  pay: "online" | "cash";
}

/** The most of one line the server accepts. */
const LINE_MAX = 50;
const CATEGORY_ORDER = ["fish", "shell", "bowl", "box", "limited", "main", "addon"];

/** Why there is no delivery fee, in words the customer can act on. Anything else is "try again". */
const FEE_PROBLEM: Record<string, Key> = { too_far: "tooFar", out_of_area: "outOfArea", slow_down: "quoteSlow" };

/**
 * A page opened before the site was updated can no longer talk to it. Load it
 * again, once; the cart and the contact details are kept on the device.
 */
function reloadIfOld(e: unknown): boolean {
  if (!isOldPage(e)) return false;
  try {
    if (Date.now() - Number(sessionStorage.getItem("reloaded") ?? 0) < 60_000) return false;
    sessionStorage.setItem("reloaded", String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

const lineKey = (productId: number, options: Picked) =>
  productId + ":" + options.map((o) => o.groupId + "=" + o.choiceId).sort().join(",");

function findZone(zones: Zone[], postcode: string): Zone | undefined {
  const pc = postcode.trim();
  if (pc.length < 5) return undefined;
  return zones.find((z) => z.postcodes.some((p) => (p.endsWith("*") ? pc.startsWith(p.slice(0, -1)) : p === pc)));
}

function load(key: string): Partial<Saved> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

/** − [number] +. The number can be typed, so ten portions is not ten taps. */
function Stepper({ value, max, min = 0, label, onChange }: { value: number; max: number; min?: number; label: string; onChange: (n: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="qty">
      <button type="button" aria-label="−" disabled={value <= min} onClick={() => onChange(value - 1)}>−</button>
      <input
        aria-label={label} inputMode="numeric" pattern="[0-9]*" value={draft ?? String(value)}
        onFocus={(e) => { setDraft(String(value)); e.target.select(); }}
        onChange={(e) => {
          const text = e.target.value.replace(/\D/g, "").slice(0, 3);
          setDraft(text);
          if (text !== "" && Number(text) >= Math.max(min, 1)) onChange(Number(text));
        }}
        onBlur={() => setDraft(null)}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
      />
      <button type="button" aria-label="+" disabled={value >= max} onClick={() => onChange(value + 1)}>+</button>
    </div>
  );
}

const noop = () => () => {};

/**
 * The saved cart lives in the browser, so the first paint (which must match
 * the server) starts empty and the real shop mounts once the page is live.
 */
export default function Shop(props: { menu: Menu; lang: Lang; again: Again | null; maps: MapsConfig | null }) {
  const live = useSyncExternalStore(noop, () => true, () => false);
  const storeKey = `kaisen:${props.menu.store.slug}`;
  return live
    ? <ShopInner key="live" {...props} storeKey={storeKey} saved={load(storeKey)} live />
    : <ShopInner key="first" {...props} storeKey={storeKey} saved={{}} live={false} />;
}

function ShopInner({ menu, lang, again, maps, storeKey, saved, live }: { menu: Menu; lang: Lang; again: Again | null; maps: MapsConfig | null; storeKey: string; saved: Partial<Saved>; live: boolean }) {
  const t = tr(lang);
  const s = menu.store.settings;
  const money = (c: number) => formatMoney(c, s.currency);
  const sdOpen = menu.sameday.state === "open";

  const [carts, setCarts] = useState<Record<Mode, Line[]>>(() => {
    const base: Record<Mode, Line[]> = { sameday: saved.carts?.sameday ?? [], preorder: saved.carts?.preorder ?? [] };
    if (again) base[again.channel] = again.lines.map((l) => ({ ...l, key: lineKey(l.productId, l.options) }));
    return base;
  });
  const [mode, setMode] = useState<Mode>(() => {
    if (again) return again.channel;
    const want: Mode = sdOpen || !menu.preorder ? "sameday" : "preorder";
    const other: Mode = want === "sameday" ? "preorder" : "sameday";
    // Come back to whichever entrance holds the cart.
    return !saved.carts?.[want]?.length && saved.carts?.[other]?.length ? other : want;
  });
  const [sheet, setSheet] = useState<{ p: MenuProduct; picked: Record<string, string[]>; qty: number } | null>(null);
  const [fulfil, setFulfil] = useState<"pickup" | "delivery">(saved.fulfil ?? "pickup");
  const [date, setDate] = useState(menu.preorder?.fulfilDates[0] ?? "");
  const [slot, setSlot] = useState("");
  const [f, setF] = useState({
    name: saved.contact?.name ?? "", phone: saved.contact?.phone ?? "", address: saved.contact?.address ?? "",
    postcode: saved.contact?.postcode ?? "", addressDetail: saved.contact?.addressDetail ?? "", note: "",
  });
  const [geo, setGeo] = useState<{ lat: number | null; lng: number | null; placeId: string }>({
    lat: saved.contact?.lat ?? null, lng: saved.contact?.lng ?? null, placeId: saved.contact?.placeId ?? "",
  });
  const contact = useMemo(() => ({ name: f.name, phone: f.phone, address: f.address, postcode: f.postcode, addressDetail: f.addressDetail, ...geo }), [f, geo]);
  const [pay, setPay] = useState<"online" | "cash">(saved.pay ?? "online");
  const byQuote = (s.delivery?.pricing ?? "quote") === "quote";
  const [quoted, setQuoted] = useState<{ key: string; res: FeeResult } | null>(null);
  /** Bumped to ask the courier again, after the server says the price moved. */
  const [requote, setRequote] = useState(0);
  const [error, setError] = useState("");
  const [flash, setFlash] = useState("");
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pending, start] = useTransition();

  // Remember the cart and contact details on this device only.
  useEffect(() => {
    // The stand-in painted before the saved state is read must never write over it.
    if (!live) return;
    if (!saved.carts && !again && carts.sameday.length + carts.preorder.length === 0 && !f.name && !f.phone) return;
    try {
      localStorage.setItem(storeKey, JSON.stringify({ carts, contact, fulfil, pay } satisfies Saved));
    } catch { /* private mode: the order still works, it is just not remembered */ }
  }, [carts, contact, f.name, f.phone, fulfil, pay, storeKey, saved.carts, again, live]);
  useEffect(() => {
    if (live && again) history.replaceState(null, "", location.pathname + (lang === "en" ? "?lang=en" : ""));
  }, [again, lang, live]);

  // The floating "go to cart" bar is only a shortcut from the menu; once the cart is on screen it would cover the form.
  const [atCart, setAtCart] = useState(false);
  useEffect(() => {
    const el = document.getElementById("checkout");
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setAtCart(e.isIntersecting), { rootMargin: "0px 0px -25% 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const products = useMemo(() => (mode === "sameday" ? menu.sameday.products : menu.preorder?.products ?? []), [mode, menu]);
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const canOrder = mode === "sameday" ? sdOpen : !!menu.preorder;
  const cart = carts[mode].filter((l) => byId.has(l.productId) && l.qty > 0);
  const inCart = (id: number, exceptKey?: string) =>
    cart.filter((l) => l.productId === id && l.key !== exceptKey).reduce((n, l) => n + l.qty, 0);
  /** How many of this line may be ordered: what is left, less other lines of the same dish. */
  const maxFor = (p: MenuProduct, key: string) => Math.max(0, Math.min(LINE_MAX, p.left == null ? LINE_MAX : p.left - inCart(p.id, key)));
  const say = (text: string) => {
    setFlash(text);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(""), 2600);
  };
  const setQty = (p: MenuProduct, options: Picked, want: number) => {
    const key = lineKey(p.id, options);
    const max = maxFor(p, key);
    const qty = Math.max(0, Math.min(want, max));
    if (want > max) say(t("qtyMax", { n: max, name: pick(lang, p.nameZh, p.nameEn) }));
    setCarts((all) => {
      const rest = all[mode].filter((l) => l.key !== key);
      const at = all[mode].findIndex((l) => l.key === key);
      if (qty === 0) return { ...all, [mode]: rest };
      const line = { key, productId: p.id, qty, options };
      return { ...all, [mode]: at < 0 ? [...all[mode], line] : all[mode].map((l) => (l.key === key ? line : l)) };
    });
  };
  const lineQty = (key: string) => cart.find((l) => l.key === key)?.qty ?? 0;
  const unit = (l: { productId: number; options: Picked }) => {
    const p = byId.get(l.productId)!;
    return p.priceCents + l.options.reduce((sum, o) =>
      sum + (p.options.find((g) => g.id === o.groupId)?.choices.find((c) => c.id === o.choiceId)?.priceCents ?? 0), 0);
  };

  const day = mode === "sameday" ? menu.today : date;
  const allSlots = fulfil === "pickup" ? s.pickupSlots : s.deliverySlots;
  const cap = fulfil === "pickup" ? s.pickupSlotCapacity : s.deliverySlotCapacity;
  const slotFull = (x: string) => (menu.slotUsage[`${day}|${fulfil}|${x}`] ?? 0) >= cap;
  const slotOk = (x: string) => mode === "sameday"
    ? (fulfil === "pickup" ? menu.sameday.pickupSlots : menu.sameday.deliverySlots).includes(x) : !slotFull(x);
  // The earliest slot that can still be had is chosen unless the customer picks another.
  const chosenSlot = allSlots.includes(slot) && slotOk(slot) ? slot : allSlots.find(slotOk) ?? "";

  const count = cart.reduce((n, l) => n + l.qty, 0);
  const subtotal = cart.reduce((sum, l) => sum + unit(l) * l.qty, 0);
  const zone = fulfil === "delivery" && !byQuote ? findZone(s.zones, f.postcode) : undefined;
  const freeAt = s.freeDeliveryMinCents;
  const free = freeAt != null && subtotal >= freeAt;
  // Courier pricing: the fee is whatever the courier asks for this pin, fetched when the pin moves.
  const pinKey = fulfil === "delivery" && byQuote && geo.lat != null && geo.lng != null ? `${geo.lat.toFixed(5)},${geo.lng.toFixed(5)}|${requote}` : "";
  const quote = pinKey && quoted?.key === pinKey ? quoted.res : null;
  const feeKnown = byQuote ? !!quote?.ok : !!zone;
  const fee = fulfil !== "delivery" || free ? 0 : byQuote ? (quote?.ok ? quote.courierFeeCents : 0) : zone?.feeCents ?? 0;
  const total = subtotal + fee;
  const belowMin = fulfil === "delivery" && subtotal < s.deliveryMinCents;
  const cashBlocked = fulfil === "delivery" && total > s.cashDeliveryCapCents;
  // The store's own QR, when it is on, takes the place of the payment page.
  const direct = s.payQr?.on && s.payQr.image ? "qr" : "online";
  const payMethod = !s.acceptCash || cashBlocked || pay !== "cash" ? direct : "cash";
  const quoteKey: Key = quote && !quote.ok ? FEE_PROBLEM[quote.code] ?? "quoteFail" : "quoteFail";
  const quoteProblem = quote && !quote.ok ? t(quoteKey, { km: String(quote.detail?.maxKm ?? s.delivery?.maxKm ?? "") }) : "";

  const slug = menu.store.slug;
  const pinAddress = useRef(f.address);
  useEffect(() => { pinAddress.current = f.address; });
  useEffect(() => {
    if (!pinKey) return;
    let stale = false;
    const [lat, lng] = pinKey.split("|")[0].split(",").map(Number);
    // A dragged pin reports many positions; wait for it to rest.
    const timer = setTimeout(async () => {
      // A hiccup on the way (weak signal, the site restarting) is tried again before the customer hears of it.
      for (const wait of [1500, 4000, 0]) {
        const res = await quoteFee(slug, { lat, lng, address: pinAddress.current, lang }).catch((e): FeeResult => {
          if (reloadIfOld(e)) stale = true;
          return { ok: false, code: "no_answer" };
        });
        if (stale) return;
        if (res.ok || res.code !== "no_answer" || !wait) return setQuoted({ key: pinKey, res });
        await new Promise((r) => setTimeout(r, wait));
        if (stale) return;
      }
    }, 350);
    return () => { stale = true; clearTimeout(timer); };
  }, [pinKey, slug, lang]);

  /** The first thing still missing, with the field to jump to. */
  const missing = (): [Key, string] | null => {
    if (!chosenSlot) return ["needSlot", "f-slot"];
    if (!f.name.trim()) return ["needName", "f-name"];
    if (f.phone.replace(/\D/g, "").length < 9) return ["needPhone", "f-phone"];
    if (fulfil === "delivery") {
      if (!f.address.trim()) return ["needAddress", "f-address"];
      if (byQuote) {
        if (!pinKey) return [maps ? "needPin" : "needPinHere", "f-address"];
        if (!quote) return ["feeWait", "f-fee"];
        if (!quote.ok) return [quoteKey, "f-address"];
      } else if (!zone) return [f.postcode.trim().length >= 5 ? "zoneNone" : "needPostcode", "f-postcode"];
      if (belowMin) return ["needMin", "menu"];
    }
    return null;
  };

  const submit = () => {
    const miss = missing();
    if (miss) {
      setError(t(miss[0], { amt: money(s.deliveryMinCents), km: String(s.delivery?.maxKm ?? "") }));
      const el = document.getElementById(miss[1]);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
      if (el instanceof HTMLInputElement) el.focus({ preventScroll: true });
      return;
    }
    start(async () => {
      setError("");
      const res = await submitOrder(menu.store.slug, {
        channel: mode, batchId: mode === "preorder" ? menu.preorder?.batchId : undefined,
        fulfil, fulfilDate: day, slot: chosenSlot,
        items: cart.map((l) => ({ productId: l.productId, qty: l.qty, options: l.options })),
        name: f.name, phone: f.phone, address: f.address, postcode: f.postcode, addressDetail: f.addressDetail,
        lat: geo.lat, lng: geo.lng, placeId: geo.placeId || null, note: f.note, payMethod, lang,
        ...(fulfil === "delivery" && byQuote ? { shownFeeCents: fee } : {}),
      }).catch((e) => {
        if (reloadIfOld(e)) return null;
        return { ok: false as const, code: "other", detail: undefined };
      });
      if (!res) return;
      if (res.ok) {
        // The order exists now; an emptied cart keeps it from being placed twice.
        try {
          localStorage.setItem(storeKey, JSON.stringify({ carts: { ...carts, [mode]: [] }, contact, fulfil, pay } satisfies Saved));
        } catch { /* nothing to clear */ }
        // Someone who leaves the payment page can still find the order and pay it.
        rememberOrder(menu.store.slug, { url: res.orderUrl, code: res.code });
        window.location.href = res.url;
      } else if (res.code === "fee_changed") {
        // The courier's price moved since it was shown. Show the new one and let the customer decide.
        setRequote((n) => n + 1);
        setError(t("feeChanged", { amt: money(Number(res.detail?.feeCents ?? 0)) }));
      } else setError(res.code === "too_far" ? t("tooFar", { km: String(res.detail?.maxKm ?? s.delivery?.maxKm ?? "") }) : errorText(lang, res.code));
    });
  };

  const sdMsg = menu.sameday.state === "paused" ? t("sdPaused")
    : menu.sameday.state === "closed" ? t("sdClosed", { open: s.openTime, close: s.closeTime })
    : menu.sameday.state === "no_slots" ? t("sdNoSlots") : "";
  const input = (k: keyof typeof f, label: string, extra: Record<string, string> = {}) => (
    <label className="field"><span>{label}</span>
      <input id={"f-" + k} value={f[k]} onChange={(e) => { setF({ ...f, [k]: e.target.value }); setError(""); }} {...extra} />
    </label>
  );
  const optionNames = (p: MenuProduct, options: Picked) => options.map((o) => {
    const c = p.options.find((g) => g.id === o.groupId)?.choices.find((x) => x.id === o.choiceId);
    return c ? pick(lang, c.nameZh, c.nameEn) : "";
  }).filter(Boolean).join(", ");

  const groups = [...new Set(products.map((p) => p.category))]
    .sort((a, b) => (CATEGORY_ORDER.indexOf(a) + 99) % 99 - (CATEGORY_ORDER.indexOf(b) + 99) % 99)
    .map((c) => ({ c, list: products.filter((p) => p.category === c) }));
  const catName = (c: string) => (CATEGORY_ORDER.includes(c) ? t(("cat_" + c) as Key) : c);

  const sheetOptions: Picked = sheet ? Object.entries(sheet.picked).flatMap(([groupId, ids]) => ids.map((choiceId) => ({ groupId, choiceId }))) : [];
  const sheetKey = sheet ? lineKey(sheet.p.id, sheetOptions) : "";
  const sheetMax = sheet ? maxFor(sheet.p, sheetKey) - lineQty(sheetKey) : 0;

  return (
    <main className="wrap" id="menu">
      <div className="modes">
        <button className="mode" aria-pressed={mode === "sameday"} onClick={() => setMode("sameday")}>
          <b>{t("today")}</b><span>{sdMsg || t("todaySub")}</span>
        </button>
        <button className="mode" aria-pressed={mode === "preorder"} onClick={() => setMode("preorder")}>
          <b>{t("preorder")}</b>
          {menu.preorder ? (
            <>
              <span className="l">{t("preorderArrive", { date: fmtDate(lang, menu.preorder.arriveDate) })}</span>
              <span className="l">{t("preorderBy", { cutoff: fmtDateTime(lang, menu.preorder.cutoffAt, s.timezone) })}</span>
            </>
          ) : <span>{t("noBatch")}</span>}
        </button>
      </div>
      {mode === "sameday" && sdMsg && <p className="banner">{sdMsg}</p>}
      {mode === "preorder" && !menu.preorder && <p className="banner">{t("noBatch")}</p>}
      <p className="note" style={{ marginBottom: 12 }}>{pick(lang, s.noticeZh, s.noticeEn)}</p>

      {/* Until the saved cart is read the page is a stand-in; taps on it would be lost. */}
      <div className="checkout" inert={!live}>
        <section>
          {groups.map(({ c, list }) => (
            <div key={c}>
              {groups.length > 1 && <h2 className="cat">{catName(c)}</h2>}
              <div className="grid">
                {list.map((p) => {
                  const plain = lineKey(p.id, []);
                  const n = inCart(p.id);
                  const out = p.left != null && p.left <= 0;
                  const mustChoose = p.options.some((g) => g.required);
                  const name = pick(lang, p.nameZh, p.nameEn);
                  const openSheet = () => setSheet({ p, picked: {}, qty: 1 });
                  return (
                    <article className="card" key={p.id}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {p.image ? <img src={p.image} alt="" loading="lazy" /> : <div className="ph" />}
                      <div className="b">
                        <h3>{name}</h3>
                        <p className="note">{pick(lang, p.descZh, p.descEn)}</p>
                        <div className="row">
                          <span className="price">{hasFromPrice(p.options) ? t("priceFrom", { amt: money(p.priceCents) }) : money(p.priceCents)}</span>
                          {out ? <span className="tag red">{t("soldOut")}</span>
                            : p.left != null && p.left <= 10 && <span className="tag">{t("left", { n: p.left })}</span>}
                          {!out && (mustChoose
                            ? <button className="btn sm sea" disabled={!canOrder || maxFor(p, "") <= 0} onClick={openSheet}>{t("choose")}{n > 0 ? ` · ${n}` : ""}</button>
                            : lineQty(plain) > 0
                              ? <Stepper value={lineQty(plain)} max={maxFor(p, plain)} label={name} onChange={(q) => setQty(p, [], q)} />
                              : <button className="btn sm sea" disabled={!canOrder || maxFor(p, plain) <= 0} onClick={() => setQty(p, [], 1)}>{t("add")}</button>)}
                        </div>
                        {!out && !mustChoose && p.options.length > 0 && (
                          <button className="link" disabled={!canOrder || maxFor(p, "") - 0 <= 0} onClick={openSheet}>
                            {t("withOptions")}{n > lineQty(plain) ? ` · ${t("countN", { n })}` : ""}
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          ))}
        </section>

        <section className="panel" id="checkout" style={{ marginTop: 0 }}>
          <h2>{t("cart")}{count > 0 && <small> · {t(count === 1 && lang === "en" ? "count1" : "countN", { n: count })}</small>}</h2>
          {cart.length === 0 && <p className="note">{t("cartEmpty")}</p>}
          {cart.map((l) => {
            const p = byId.get(l.productId)!;
            const names = optionNames(p, l.options);
            const name = pick(lang, p.nameZh, p.nameEn);
            return (
              <div className="line" key={l.key}>
                <div>{name}{names && <div className="note">{names}</div>}<div className="note">{money(unit(l))}</div></div>
                <Stepper value={l.qty} max={maxFor(p, l.key)} label={name} onChange={(q) => setQty(p, l.options, q)} />
                <b className="amt">{money(unit(l) * l.qty)}</b>
                <button className="x" aria-label={`${t("remove")} ${name}`} onClick={() => setQty(p, l.options, 0)}>×</button>
              </div>
            );
          })}

          <div className="field"><span>{t("how")}</span>
            <div className="seg">
              {(["pickup", "delivery"] as const).map((x) => (
                <button key={x} className="opt" aria-pressed={fulfil === x} onClick={() => { setFulfil(x); setError(""); }}>{t(x)}</button>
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
          <div className="field" id="f-slot"><span>{t("slot")}{mode === "sameday" ? ` · ${fmtDate(lang, menu.today)}` : ""}</span>
            <div className="seg wrapx">
              {allSlots.map((x) => (
                <button key={x} className="opt" disabled={!slotOk(x)} aria-pressed={chosenSlot === x} onClick={() => { setSlot(x); setError(""); }}>
                  {x}{!slotOk(x) && <small>{t(slotFull(x) ? "slotFull" : "slotLate")}</small>}
                </button>
              ))}
            </div>
          </div>
          {input("name", t("name"), { autoComplete: "name" })}
          {input("phone", t("phone"), { type: "tel", inputMode: "tel", autoComplete: "tel", placeholder: "012 345 6789" })}
          {fulfil === "delivery" && (
            <>
              <AddressPicker
                id="f-address" maps={maps} lang={lang} value={{ address: f.address, postcode: f.postcode, ...geo }}
                onChange={(patch) => {
                  const { lat, lng, placeId, ...text } = patch;
                  if (Object.keys(text).length) setF((cur) => ({ ...cur, ...text }));
                  if (lat !== undefined || lng !== undefined || placeId !== undefined) {
                    setGeo((cur) => ({ lat: lat !== undefined ? lat : cur.lat, lng: lng !== undefined ? lng : cur.lng, placeId: placeId !== undefined ? placeId : cur.placeId }));
                  }
                  setError("");
                }}
                needPin={byQuote}
                texts={{
                  label: t("address"), placeholder: t("addrPlaceholder"), myLocation: t(maps ? "addrHere" : "addrHereOnly"), locating: t("addrLocating"),
                  locateFail: t("addrLocateFail"), located: t("addrLocated"), pickHint: t("addrPickHint"),
                  locatedPlain: t("addrLocatedPlain"), pinned: t("addrPinned"),
                }}
              />
              {input("addressDetail", t("addrDetail"), { placeholder: t("addrDetailPh"), autoComplete: "address-line2", maxLength: "200" })}
              {byQuote ? (
                <>
                  {quoteProblem && <p className="err">{quoteProblem}</p>}
                  {quoteProblem && quoteKey === "quoteFail" && <button type="button" className="btn sm" onClick={() => { setError(""); setRequote((n) => n + 1); }}>{t("quoteRetry")}</button>}
                  {quote?.ok && <p className="note" id="f-fee">{t(free ? "feeByFree" : "feeBy", { km: (quote.distanceM / 1000).toFixed(1), amt: money(quote.courierFeeCents) })}</p>}
                  {pinKey && !quote && <p className="note" id="f-fee">{t("feeWait")}</p>}
                  {!pinKey && <p className="note">{t(maps ? "feeNeedPin" : "feeNeedHere")}</p>}
                </>
              ) : (
                <>
                  {input("postcode", t("postcode"), { inputMode: "numeric", autoComplete: "postal-code", maxLength: "5" })}
                  {f.postcode.trim().length >= 5 && (zone
                    ? <p className="note">{t("zoneIs", { zone: pick(lang, zone.nameZh, zone.nameEn) })}</p>
                    : <p className="err">{t("zoneNone")}</p>)}
                </>
              )}
              {belowMin && <p className="err">{t("minDelivery", { amt: money(s.deliveryMinCents) })}</p>}
              {feeKnown && freeAt != null && subtotal < freeAt && <p className="note">{t("freeMore", { amt: money(freeAt - subtotal) })}</p>}
              <p className="note">{t(byQuote ? "ruleFailCourier" : "ruleFail")}</p>
            </>
          )}
          {input("note", t("note"))}

          {s.acceptCash ? (
            <div className="field"><span>{t("payHow")}</span>
              <div className="seg">
                <button className="opt" aria-pressed={payMethod !== "cash"} onClick={() => setPay("online")}>
                  {t("payOnline")}<small>{t("payOnlineSub")}</small>
                </button>
                <button className="opt" disabled={cashBlocked} aria-pressed={payMethod === "cash"} onClick={() => setPay("cash")}>
                  {t("payCash")}<small>{cashBlocked ? t("cashCap", { amt: money(s.cashDeliveryCapCents) }) : t("payCashSub")}</small>
                </button>
              </div>
            </div>
          ) : <p className="note" style={{ marginTop: 12 }}>{t(direct === "qr" ? "payQrOnly" : "payOnlineOnly")}</p>}

          <div style={{ marginTop: 14 }}>
            <div className="sum"><span>{t("subtotal")}</span><span>{money(subtotal)}</span></div>
            {fulfil === "delivery" && <div className="sum"><span>{t("deliveryFee")}</span><span>{feeKnown ? (fee === 0 ? t("free") : money(fee)) : pinKey && !quote ? "…" : "–"}</span></div>}
            <div className="sum big"><span>{t("total")}</span><span>{money(total)}</span></div>
          </div>
          {error && <p className="err" role="alert" style={{ marginTop: 10 }}>{error}</p>}
          <button className="btn pri block" style={{ marginTop: 12 }} disabled={cart.length === 0 || !canOrder || pending} onClick={submit}>
            {pending ? t("sending") : t(payMethod === "qr" ? "placeQr" : payMethod === "online" ? "placeOnline" : "placeCash", { amt: money(total) })}
          </button>
        </section>
      </div>

      {flash && <div className="toast" role="status">{flash}</div>}
      {cart.length > 0 && !atCart && (
        <div className="bar"><a className="btn pri block" href="#checkout">{t("viewCart")} · {t(count === 1 && lang === "en" ? "count1" : "countN", { n: count })} · {money(total)}</a></div>
      )}

      {sheet && (
        <div className="sheet" onClick={() => setSheet(null)}>
          <div onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={pick(lang, sheet.p.nameZh, sheet.p.nameEn)}>
            <div className="sheethead">
              <h2>{pick(lang, sheet.p.nameZh, sheet.p.nameEn)}</h2>
              <button className="x" aria-label={t("close")} onClick={() => setSheet(null)}>×</button>
            </div>
            {sheet.p.options.map((g) => (
              <div className="field" key={g.id}><span>{pick(lang, g.nameZh, g.nameEn)}</span>
                <div className="seg wrapx">
                  {g.choices.map((c) => {
                    const cur = sheet.picked[g.id] ?? [];
                    const on = cur.includes(c.id);
                    return (
                      <button key={c.id} className="opt" aria-pressed={on} onClick={() => setSheet({
                        ...sheet, picked: { ...sheet.picked, [g.id]: on ? cur.filter((x) => x !== c.id) : g.multi ? [...cur, c.id] : [c.id] },
                      })}>
                        {pick(lang, c.nameZh, c.nameEn)}{g.id === SIZE_GROUP ? <small>{money(sheet.p.priceCents + c.priceCents)}</small> : c.priceCents > 0 && <small>+{money(c.priceCents)}</small>}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
            <div className="field"><span>{t("qty")}</span>
              <Stepper value={Math.min(sheet.qty, Math.max(sheetMax, 1))} min={1} max={sheetMax} label={t("qty")}
                onChange={(q) => {
                  if (q > sheetMax) say(t("qtyMax", { n: sheetMax + lineQty(sheetKey), name: pick(lang, sheet.p.nameZh, sheet.p.nameEn) }));
                  setSheet({ ...sheet, qty: Math.max(1, Math.min(q, sheetMax)) });
                }} />
            </div>
            <button className="btn pri block" style={{ marginTop: 16 }}
              disabled={sheetMax <= 0 || sheet.p.options.some((g) => g.required && !(sheet.picked[g.id] ?? []).length)}
              onClick={() => {
                const q = Math.min(sheet.qty, sheetMax);
                setQty(sheet.p, sheetOptions, lineQty(sheetKey) + q);
                setSheet(null);
              }}>
              {t("addN", { n: Math.min(sheet.qty, Math.max(sheetMax, 1)) })} · {money(unit({ productId: sheet.p.id, options: sheetOptions }) * Math.min(sheet.qty, Math.max(sheetMax, 1)))}
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
