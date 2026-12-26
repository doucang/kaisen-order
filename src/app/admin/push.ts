"use server";
import { and, asc, eq, notInArray } from "drizzle-orm";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db/client";
import { pushSubs } from "@/db/schema";
import { knownPushService, noteSiteOrigin, vapid, webPushSender } from "@/core/push";
import { requireStaff, siteOrigin } from "../lib/session";

const Sub = z.object({
  endpoint: z.string().url().max(1000),
  keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }),
});

/** Devices one person may have switched on. The oldest drops off when a new one is added. */
const PER_STAFF = 5;

/** This device wants to be told about new orders. Called again now and then so the server's list stays true. */
export async function pushSubscribe(raw: unknown, label: string): Promise<{ ok: boolean }> {
  const s = await requireStaff();
  const parsed = Sub.safeParse(raw);
  if (!parsed.success || !knownPushService(parsed.data.endpoint)) return { ok: false };
  const db = await getDb();
  const { endpoint, keys } = parsed.data;
  const row = { storeId: s.storeId, staffId: s.staffId, p256dh: keys.p256dh, auth: keys.auth, label: String(label).slice(0, 60), fails: 0 };
  await db.insert(pushSubs).values({ endpoint, ...row }).onConflictDoUpdate({ target: pushSubs.endpoint, set: row });
  const mine = await db.select({ id: pushSubs.id }).from(pushSubs).where(eq(pushSubs.staffId, s.staffId)).orderBy(asc(pushSubs.id));
  const keep = mine.slice(-PER_STAFF).map((m) => m.id);
  if (mine.length > keep.length) await db.delete(pushSubs).where(and(eq(pushSubs.staffId, s.staffId), notInArray(pushSubs.id, keep)));
  await noteSiteOrigin(db, await siteOrigin());
  return { ok: true };
}

export async function pushUnsubscribe(endpoint: string): Promise<void> {
  const s = await requireStaff();
  await (await getDb()).delete(pushSubs).where(and(eq(pushSubs.endpoint, String(endpoint)), eq(pushSubs.storeId, s.storeId)));
}

/** Send one message to this device now, so the person sees that it works. */
export async function pushTest(endpoint: string): Promise<{ ok: boolean }> {
  const s = await requireStaff();
  const db = await getDb();
  const [sub] = await db.select().from(pushSubs).where(and(eq(pushSubs.endpoint, String(endpoint)), eq(pushSubs.staffId, s.staffId)));
  if (!sub) return { ok: false };
  const payload = JSON.stringify({ title: "通知已开启", body: "以后来了新订单，这台设备会收到提醒。", url: "/admin", tag: "test" });
  const r = await webPushSender(sub, payload, await vapid(db));
  if (r === "gone") await db.delete(pushSubs).where(eq(pushSubs.id, sub.id));
  return { ok: r === "ok" };
}

/** The owner takes a device off the list, for example a phone that left with a former employee. */
export async function actPushRemove(formData: FormData) {
  const s = await requireStaff(["owner"]);
  await (await getDb()).delete(pushSubs).where(and(eq(pushSubs.id, Number(formData.get("id"))), eq(pushSubs.storeId, s.storeId)));
  redirect("/admin?tab=settings");
}
