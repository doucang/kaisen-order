import { notFound, redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { deliveries, orders, stores } from "@/db/schema";
import { processCourierWebhook } from "@/core/delivery";
import { formatMoney } from "@/core/money";
import { isCourierTest } from "@/delivery";
import { signMockCourier } from "@/delivery/mock";
import type { CourierState } from "@/delivery/provider";
import { COURIER_ZH } from "../../../admin/labels";

export const dynamic = "force-dynamic";
export const metadata = { title: "模拟司机" };

async function load(ref: string) {
  const db = await getDb();
  const [row] = await db.select({ d: deliveries, order: orders, store: stores }).from(deliveries)
    .innerJoin(orders, eq(orders.id, deliveries.orderId)).innerJoin(stores, eq(stores.id, orders.storeId))
    .where(and(eq(deliveries.provider, "mock"), eq(deliveries.ref, ref)));
  return { db, row };
}

const DRIVER = { name: "Ali（模拟司机）", phone: "+60123456789", plate: "WXY 1234" };
/** What a driver can do next from each state. */
const NEXT: Record<string, [CourierState["status"], string][]> = {
  assigning: [["on_going", "司机接单"], ["expired", "一直没有司机接单（过期）"]],
  on_going: [["picked_up", "司机到店取货"], ["rejected", "司机接单后退单"]],
  picked_up: [["completed", "送到客人手上"], ["canceled", "送不到，Lalamove 取消了这一趟"]],
};

/**
 * Plays the driver while no courier account exists. Each button sends the
 * same kind of signed notification a courier would, through the same code.
 */
export default async function MockCourier({ params }: PageProps<"/delivery/mock/[ref]">) {
  if (!isCourierTest()) notFound();
  const { ref } = await params;
  const { row } = await load(ref);
  if (!row) notFound();

  async function notify(formData: FormData) {
    "use server";
    if (!isCourierTest()) notFound();
    const { db, row } = await load(ref);
    if (!row) notFound();
    const status = String(formData.get("status")) as CourierState["status"];
    if (!NEXT[row.d.status]?.some(([s]) => s === status)) redirect(`/delivery/mock/${ref}`);
    const state: CourierState = { ref, status, driver: status === "expired" ? null : DRIVER };
    const body = JSON.stringify(state);
    await processCourierWebhook(db, "mock", body, new Headers({ "x-mock-signature": signMockCourier(body) }), "");
    redirect(`/delivery/mock/${ref}`);
  }

  const steps = NEXT[row.d.status] ?? [];
  return (
    <>
      <div className="testbar">模拟司机页，测试用。不会真的叫车，也不会扣钱。</div>
      <main className="wrap" style={{ maxWidth: 480 }}>
        <h1>订单 {row.order.code} 的配送</h1>
        <div className="status ok">{COURIER_ZH[row.d.status] ?? row.d.status}</div>
        <p className="note">送到：{row.order.addressDetail} {row.order.address}</p>
        <p className="note">车费 {formatMoney(row.d.feeCents + row.d.tipCents, row.store.settings.currency)} · 约 {(row.d.distanceM / 1000).toFixed(1)} 公里</p>
        {steps.length > 0 ? (
          <form action={notify} style={{ display: "grid", gap: 10, marginTop: 20 }}>
            <p className="note">假装你是司机，按一下看看店里后台和客人的订单页怎么变：</p>
            {steps.map(([s, label], i) => <button key={s} className={`btn block ${i === 0 ? "pri" : ""}`} name="status" value={s}>{label}</button>)}
          </form>
        ) : <p style={{ marginTop: 20 }}>这一趟已经结束。</p>}
        <p style={{ marginTop: 16 }}><a href={`/${row.store.slug}/o/${row.order.token}`}>看客人的订单页</a></p>
      </main>
    </>
  );
}
