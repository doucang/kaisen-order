import Link from "next/link";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { stores } from "@/db/schema";
import { listOrders } from "@/core/reports";
import { addDays, localParts } from "@/core/time";
import { fmtDate } from "@/i18n";
import { requireStaff } from "../lib/session";
import { logout } from "../admin/actions";
import { ERR_ZH } from "../admin/labels";
import OrderCard from "../admin/OrderCard";
import Live from "../lib/Live";

export const dynamic = "force-dynamic";
export const metadata = { title: "配送" };

export default async function Driver({ searchParams }: PageProps<"/driver">) {
  const session = await requireStaff(["driver", "owner", "staff"]);
  const sp = await searchParams;
  const db = await getDb();
  const [store] = await db.select().from(stores).where(eq(stores.id, session.storeId));
  const today = localParts(new Date(), store.settings.timezone).date;
  const d = sp.d === "tomorrow" ? addDays(today, 1) : today;
  const back = `/driver${sp.d === "tomorrow" ? "?d=tomorrow" : ""}`;
  const all = await listOrders(db, store.id, { fulfilDate: d, fulfil: "delivery", statuses: ["confirmed", "ready", "out_for_delivery", "completed"] });
  const slots = [...new Set(all.map((o) => o.slot))].sort();
  const err = typeof sp.err === "string" ? sp.err : "";
  return (
    <>
      <div className="top"><b>配送 · {store.nameZh}</b><span className="note" style={{ color: "#fff" }}>{session.name}</span><form action={logout}><button>退出</button></form></div>
      <main className="wrap" style={{ maxWidth: 620 }}>
        {err && <p className="banner" role="alert">{ERR_ZH[err] ?? "没有成功，请再试一次。"}</p>}
        <Live everyMs={30000} />
        <div className="chips">
          <Link className="chip" href="/driver" prefetch={false} aria-current={d === today}>今天</Link>
          <Link className="chip" href="/driver?d=tomorrow" prefetch={false} aria-current={d !== today}>明天</Link>
        </div>
        {all.length === 0 && <p className="note">{fmtDate("zh", d)} 没有配送单。</p>}
        {slots.map((slot) => {
          const list = all.filter((o) => o.slot === slot);
          const left = list.filter((o) => o.status !== "completed");
          const cash = left.reduce((sum, o) => sum + o.owedCents, 0);
          return (
            <section key={slot}>
              <h2 style={{ marginTop: 16 }}>{slot}</h2>
              <p className="note" style={{ marginBottom: 8 }}>共 {list.length} 单，还剩 {left.length} 单{cash > 0 ? `，要收现金 ${store.settings.currency}${cash / 100}` : ""}。</p>
              {left.map((o) => <OrderCard key={o.id} o={o} back={back} currency={store.settings.currency} driver />)}
              {list.filter((o) => o.status === "completed").map((o) => <p key={o.id} className="note">✓ {o.code} {o.customerName} 已送达</p>)}
            </section>
          );
        })}
        <p className="note" style={{ marginTop: 20 }}>送不到时：打电话并等 10 分钟，仍联系不上就点“送不到，带回店里”，放回冷藏，客人当天可以到店取。</p>
      </main>
    </>
  );
}
