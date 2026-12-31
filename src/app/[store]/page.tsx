import { BrandName, hasMark } from "../lib/Brand";
import type { Metadata } from "next";
import Link from "next/link";
import { siteOrigin } from "../lib/session";
import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { getMenu, getStore } from "@/core/catalog";
import { expireHolds, qrOn } from "@/core/orders";
import { isTestMode } from "@/payments/webhook";
import type { Lang } from "@/core/types";
import { tr, pick } from "@/i18n";
import { getOrderByToken } from "@/core/reports";
import Shop, { type Again } from "./Shop";
import MyOrders from "./MyOrders";

export const dynamic = "force-dynamic";

/** What a chat app shows when the menu's link is shared: the shop's name, a line about it and its front photo. */
export async function generateMetadata({ params, searchParams }: PageProps<"/[store]">): Promise<Metadata> {
  const { store: slug } = await params;
  const lang: Lang = (await searchParams).lang === "en" ? "en" : "zh";
  const store = await getStore(await getDb(), slug);
  if (!store) return {};
  const title = pick(lang, store.nameZh, store.nameEn);
  const description = lang === "zh" ? "新鲜日式海鲜，线上点单：今天现货，或预订下一批到货。到店自取或配送。" : "Fresh Japanese seafood: order for today or pre-order the next arrival. Pickup or delivery.";
  const origin = await siteOrigin();
  const image = store.settings.heroImage;
  return {
    title, description, ...(origin ? { metadataBase: new URL(origin) } : {}),
    openGraph: { title, description, type: "website", siteName: title, ...(image && origin ? { images: [image] } : {}) },
  };
}

/** Kuala Lumpur city centre, used until a store sets its own position. */
const KL = { lat: 3.139, lng: 101.6869 };

export default async function StorePage({ params, searchParams }: PageProps<"/[store]">) {
  const { store: slug } = await params;
  const sp = await searchParams;
  const lang: Lang = sp.lang === "en" ? "en" : "zh";
  const db = await getDb();
  const store = await getStore(db, slug);
  if (!store) notFound();
  await expireHolds(db);
  const menu = await getMenu(db, store);
  // "Order the same again" from an order page: refill the cart with what can still be had.
  let again: Again | null = null;
  const prev = typeof sp.again === "string" ? await getOrderByToken(db, store.id, sp.again) : undefined;
  if (prev && (prev.channel === "preorder" || prev.channel === "sameday")) {
    const list = prev.channel === "sameday" ? menu.sameday.products : menu.preorder?.products ?? [];
    again = {
      channel: prev.channel,
      lines: prev.items.flatMap((i) => {
        const p = list.find((x) => x.id === i.productId);
        const qty = Math.min(i.qty, p?.left ?? i.qty);
        if (!p || qty < 1) return [];
        const options = i.options
          .filter((o) => p.options.some((g) => g.id === o.groupId && g.choices.some((c) => c.id === o.choiceId)))
          .map((o) => ({ groupId: o.groupId, choiceId: o.choiceId }));
        return [{ productId: p.id, qty, options }];
      }),
    };
  }
  // A browser key, restricted by website on Google's side. Without one the address is typed by hand.
  const mapsKey = process.env.GOOGLE_MAPS_BROWSER_KEY?.trim();
  const maps = mapsKey ? { key: mapsKey, mapId: process.env.GOOGLE_MAPS_MAP_ID?.trim() ?? "", center: store.settings.mapCenter ?? KL } : null;
  const t = tr(lang);
  return (
    <>
      {isTestMode() && !qrOn(store.settings) && <div className="testbar">{t("testMode")}</div>}
      <div className="top">
        <BrandName nameZh={store.nameZh} name={pick(lang, store.nameZh, store.nameEn)} tagline={lang === "zh" ? "有间日料" : "URAZUKI"} />
        <a href={lang === "zh" ? `/${slug}?lang=en` : `/${slug}`}>{lang === "zh" ? "English" : "中文"}</a>
      </div>
      {store.settings.heroImage && (
        <header className="hero" style={{ backgroundImage: `url(${store.settings.heroImage})` }}>
          <div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <h1>{hasMark(store.nameZh) ? <img src="/brand/puyue-lockup.svg" alt={pick(lang, store.nameZh, store.nameEn)} width={252} height={120} /> : pick(lang, store.nameZh, store.nameEn)}</h1>
            <p>{t("heroSub")}</p>
          </div>
        </header>
      )}
      {(store.settings.gallery?.length ?? 0) > 0 && (
        <div className="strip" aria-label={t("galleryLabel")}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {store.settings.gallery!.map((src) => <img key={src} src={src} alt="" loading="lazy" />)}
        </div>
      )}
      <MyOrders slug={slug} lang={lang} />
      <Shop menu={menu} lang={lang} again={again} maps={maps} />
      <Link className="staff" href="/admin/login" prefetch={false}>{t("staffLogin")}</Link>
    </>
  );
}
