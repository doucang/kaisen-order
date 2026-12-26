"use client";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { Lang } from "@/core/types";

interface Entry { url: string; code: string; at: number }
const KEEP = 8;
const keyOf = (slug: string) => `ks_orders_${slug}`;

/** Note an order on this device, so its page can be found again without the link. */
export function rememberOrder(slug: string, e: { url: string; code: string }) {
  try {
    const list: Entry[] = JSON.parse(localStorage.getItem(keyOf(slug)) ?? "[]");
    if (list.some((x) => x.url === e.url)) return;
    localStorage.setItem(keyOf(slug), JSON.stringify([{ ...e, at: Date.now() }, ...list].slice(0, KEEP)));
    window.dispatchEvent(new Event("ks-orders"));
  } catch { /* private mode: the link in the address bar still works */ }
}

/** Placed on an order page: opening it is enough to have it listed on the menu later. */
export function RememberOrder({ slug, url, code }: { slug: string; url: string; code: string }) {
  useEffect(() => rememberOrder(slug, { url, code }), [slug, url, code]);
  return null;
}

const subscribe = (fn: () => void) => {
  window.addEventListener("storage", fn);
  window.addEventListener("ks-orders", fn);
  return () => { window.removeEventListener("storage", fn); window.removeEventListener("ks-orders", fn); };
};

/** The customer's recent orders on this device. Nothing is shown to someone who has not ordered here. */
export default function MyOrders({ slug, lang }: { slug: string; lang: Lang }) {
  const raw = useSyncExternalStore(subscribe, () => {
    try { return localStorage.getItem(keyOf(slug)) ?? ""; } catch { return ""; }
  }, () => "");
  const list = useMemo(() => {
    try {
      const all: Entry[] = raw ? JSON.parse(raw) : [];
      const prefix = `/${slug}/o/`;
      return all.filter((e) => typeof e.url === "string" && e.url.startsWith(prefix) && /^[\w-]+$/.test(e.url.slice(prefix.length)) && typeof e.code === "string");
    } catch {
      return [];
    }
  }, [raw, slug]);
  if (list.length === 0) return null;
  const day = (at: number) => new Date(at).toLocaleDateString(lang === "zh" ? "zh-CN" : "en-MY", { month: "short", day: "numeric" });
  return (
    <details className="myorders">
      <summary>{lang === "zh" ? `我的订单（${list.length}）` : `My orders (${list.length})`}</summary>
      <ul>
        {list.map((e) => <li key={e.url}><a href={e.url}>{e.code}</a><span className="note"> · {day(e.at)}</span></li>)}
      </ul>
      <p className="note">{lang === "zh" ? "只记在这台手机上。点单号看订单状态、付款或再订一次。" : "Kept on this phone only. Tap an order to see its status, pay, or order again."}</p>
    </details>
  );
}

