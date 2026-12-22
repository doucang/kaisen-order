import crypto from "node:crypto";
import { notFound, redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { orders, payments, stores } from "@/db/schema";
import { formatMoney } from "@/core/money";
import { signMock } from "@/payments/mock";
import { isTestMode, processWebhook } from "@/payments/webhook";

export const dynamic = "force-dynamic";

async function load(ref: string) {
  const db = await getDb();
  const [row] = await db.select({ pay: payments, order: orders, store: stores }).from(payments)
    .innerJoin(orders, eq(orders.id, payments.orderId)).innerJoin(stores, eq(stores.id, orders.storeId))
    .where(and(eq(payments.provider, "mock"), eq(payments.providerRef, ref)));
  return { db, row };
}

/**
 * Stand-in for a payment company's page while no provider is chosen.
 * Pressing a button sends the same kind of signed notification a real
 * provider would send, through the same webhook code.
 */
export default async function MockPay({ params }: PageProps<"/pay/mock/[ref]">) {
  if (!isTestMode()) notFound();
  const { ref } = await params;
  const { row } = await load(ref);
  if (!row) notFound();
  const back = `/${row.store.slug}/o/${row.order.token}`;
  if (row.pay.status !== "pending") redirect(back);

  async function notify(formData: FormData) {
    "use server";
    if (!isTestMode()) notFound();
    const { db, row } = await load(ref);
    if (!row) notFound();
    const body = JSON.stringify({
      eventId: "evt_" + crypto.randomBytes(8).toString("hex"), ref,
      status: formData.get("result") === "fail" ? "failed" : "succeeded", amountCents: row.pay.amountCents,
    });
    await processWebhook(db, "mock", body, new Headers({ "x-mock-signature": signMock(body) }));
    redirect(`/${row.store.slug}/o/${row.order.token}`);
  }

  return (
    <>
      <div className="testbar">测试付款页，不会真的扣钱。Test payment page; no money is taken.</div>
      <main className="wrap" style={{ maxWidth: 480 }}>
        <h1>{formatMoney(row.pay.amountCents, row.store.settings.currency)}</h1>
        <p className="note">订单 Order {row.order.code}</p>
        <form action={notify} style={{ display: "grid", gap: 10, marginTop: 20 }}>
          <button className="btn pri block" name="result" value="ok">模拟付款成功 · Simulate success</button>
          <button className="btn block" name="result" value="fail">模拟付款失败 · Simulate failure</button>
        </form>
        <p style={{ marginTop: 16 }}><a href={back}>返回订单 · Back to order</a></p>
      </main>
    </>
  );
}
