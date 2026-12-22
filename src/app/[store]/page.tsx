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
      <Shop menu={menu} lang={lang} />
    </>
  );
}
