import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { getMenu, getStore } from "@/core/catalog";
import { expireHolds } from "@/core/orders";
import { isTestMode } from "@/payments/webhook";
import type { Lang } from "@/core/types";
import { tr, pick } from "@/i18n";
import Shop from "./Shop";

export const dynamic = "force-dynamic";

export default async function StorePage({ params, searchParams }: PageProps<"/[store]">) {
  const { store: slug } = await params;
  const sp = await searchParams;
  const lang: Lang = sp.lang === "en" ? "en" : "zh";
  const db = await getDb();
  const store = await getStore(db, slug);
  if (!store) notFound();
  await expireHolds(db);
  const menu = await getMenu(db, store);
  const t = tr(lang);
  return (
    <>
      {isTestMode() && <div className="testbar">{t("testMode")}</div>}
      <div className="top">
        <b>{pick(lang, store.nameZh, store.nameEn)}</b>
        <a href={lang === "zh" ? `/${slug}?lang=en` : `/${slug}`}>{lang === "zh" ? "English" : "中文"}</a>
      </div>
      {store.settings.heroImage && (
        <header className="hero" style={{ backgroundImage: `url(${store.settings.heroImage})` }}>
          <div><h1>{pick(lang, store.nameZh, store.nameEn)}</h1><p>{t("heroSub")}</p></div>
        </header>
      )}
      {(store.settings.gallery?.length ?? 0) > 0 && (
        <div className="strip" aria-label={t("galleryLabel")}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {store.settings.gallery!.map((src) => <img key={src} src={src} alt="" loading="lazy" />)}
        </div>
      )}
      <Shop menu={menu} lang={lang} />
    </>
  );
}
