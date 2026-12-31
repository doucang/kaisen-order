import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import type { DB } from "@/db/client";
import { SERVER, createTestDb } from "./db";
import { seedIfEmpty } from "@/db/seed";
import { batchItems, batches, notices, orders, payments, pushSubs, staff, stores } from "@/db/schema";
import { handlePaymentEvent, placeOrder, rescheduleOrder, type PlaceOrderInput } from "@/core/orders";
import { dispatchNotices } from "@/core/notify";
import type { PushResult, PushSender } from "@/core/push";
import { knownPushService } from "@/core/push";
import { LIMITS, loginAllowed, recordLoginFail, staffByPin } from "@/core/login";
import { backupDue, runBackup } from "@/core/backup";
import { editBatch, nextBatchPlan, openBatch } from "@/core/batches";
import { watch } from "@/core/scheduler";
import { allow, clientIp, resetLimits } from "@/core/ratelimit";
import { hashPin, readDevice, readSession, signDevice, signSession } from "@/core/auth";
import { OrderError } from "@/core/types";
import sharp from "sharp";
import { isOwnImage, readUpload, saveImage } from "@/core/uploads";

// 2026-12-22 14:00 in Kuala Lumpur
const NOW = new Date("2026-12-22T06:00:00Z");
const TZ = "Asia/Kuala_Lumpur";
let db: DB;
let storeId: number, ownerId: number, staffId: number, batchId: number, fulfilDate: string, productId: number;

beforeEach(async () => {
  db = await createTestDb();
  await seedIfEmpty(db, NOW);
  [{ id: storeId }] = await db.select().from(stores);
  [{ id: ownerId }] = await db.select().from(staff).where(eq(staff.role, "owner"));
  [{ id: staffId }] = await db.insert(staff).values({ storeId, name: "Mei", role: "staff", pinHash: hashPin("246810") }).returning();
  const [b] = await db.select().from(batches);
  batchId = b.id; fulfilDate = b.fulfilDates[0];
  [{ productId }] = await db.select().from(batchItems).where(eq(batchItems.batchId, b.id));
});

const pre = (over: Partial<PlaceOrderInput> = {}): PlaceOrderInput => ({
  channel: "preorder", batchId, fulfil: "pickup", fulfilDate, slot: "12:00-14:00",
  items: [{ productId, qty: 1 }], name: "Test", phone: "012-555 0100", payMethod: "online", ...over,
});
const code = async (fn: () => Promise<unknown>) => {
  try { await fn(); } catch (e) { if (e instanceof OrderError) return e.code; throw e; }
  return "no_error";
};
async function paidOrder(over: Partial<PlaceOrderInput> = {}) {
  const { order } = await placeOrder(db, "kaisen", pre(over), NOW);
  const [p] = await db.select().from(payments).where(eq(payments.orderId, order.id));
  await handlePaymentEvent(db, "mock", { eventId: "evt_" + p.providerRef, ref: p.providerRef!, status: "succeeded", amountCents: p.amountCents, chargeId: "ch_1" });
  return order;
}
const device = (who: number, n: number) => ({ storeId, staffId: who, endpoint: `https://fcm.googleapis.com/fcm/send/${who}-${n}`, p256dh: "p".repeat(40), auth: "a".repeat(16) });
function recorder(result: PushResult | ((endpoint: string) => PushResult) = "ok") {
  const sent: { endpoint: string; title: string; body: string; url: string }[] = [];
  const send: PushSender = async (to, payload) => {
    sent.push({ endpoint: to.endpoint, ...JSON.parse(payload) });
    return typeof result === "function" ? result(to.endpoint) : result;
  };
  return { sent, send };
}

describe("new order notifications", () => {
  it("tells every staff device once when an order is paid, and remembers the charge for refunds", async () => {
    await db.insert(pushSubs).values([device(ownerId, 1), device(staffId, 1)]);
    const order = await paidOrder();
    const [charge] = await db.select().from(payments).where(eq(payments.orderId, order.id));
    expect(charge.providerChargeId).toBe("ch_1");
    const { sent, send } = recorder();
    expect(await dispatchNotices(db, send, NOW)).toBe(1);
    expect(sent).toHaveLength(2);
    expect(sent[0].title).toContain(order.code);
    expect(sent[0].url).toBe(`/admin?q=${order.code}`);
    // The provider repeating its notification, or another round, does not ring again.
    const [p] = await db.select().from(payments).where(eq(payments.orderId, order.id));
    await handlePaymentEvent(db, "mock", { eventId: "evt_again", ref: p.providerRef!, status: "succeeded", amountCents: p.amountCents });
    expect(await dispatchNotices(db, send, NOW)).toBe(0);
    expect(sent).toHaveLength(2);
  });

  it("says nothing for an order that is only waiting for payment", async () => {
    await placeOrder(db, "kaisen", pre(), NOW);
    expect(await db.select().from(notices)).toHaveLength(0);
  });

  it("forgets a device that has unsubscribed and retries when nothing got through", async () => {
    await db.insert(pushSubs).values([device(ownerId, 1), device(staffId, 1)]);
    await paidOrder();
    const gone = recorder((e) => (e.endsWith(`${ownerId}-1`) ? "gone" : "failed"));
    expect(await dispatchNotices(db, gone.send, NOW)).toBe(0);
    expect((await db.select().from(pushSubs)).map((s) => s.staffId)).toEqual([staffId]);
    const [waiting] = await db.select().from(notices);
    expect(waiting.sentAt).toBeNull();
    const ok = recorder();
    expect(await dispatchNotices(db, ok.send, NOW)).toBe(1);
    expect(ok.sent).toHaveLength(1);
    // Old news is not delivered late.
    await paidOrder({ phone: "012-555 0111" });
    expect(await dispatchNotices(db, ok.send, new Date(Date.now() + 7 * 3600_000))).toBe(0);
  });

  it("sends owner matters to owners only, and nothing to someone who was removed", async () => {
    await db.insert(pushSubs).values([device(ownerId, 1), device(staffId, 1)]);
    // The seeded arrival closes within a day and no other is open.
    const [b] = await db.select().from(batches);
    await watch(db, new Date(b.cutoffAt.getTime() - 3600_000));
    const { sent, send } = recorder();
    await dispatchNotices(db, send, new Date(b.cutoffAt.getTime() - 3600_000));
    expect(sent.map((s) => s.endpoint)).toEqual([device(ownerId, 1).endpoint]);
    expect(sent[0].title).toContain("截单");
    // Said once, however often the watch runs.
    await watch(db, new Date(b.cutoffAt.getTime() - 1800_000));
    expect(await db.select().from(notices)).toHaveLength(1);

    await db.update(staff).set({ active: false }).where(eq(staff.id, staffId));
    await paidOrder();
    const later = recorder();
    await dispatchNotices(db, later.send, NOW);
    expect(later.sent.map((s) => s.endpoint)).toEqual([device(ownerId, 1).endpoint]);
  });

  it("only ever calls the browsers' own push services", () => {
    expect(knownPushService("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(knownPushService("https://web.push.apple.com/abc")).toBe(true);
    expect(knownPushService("https://updates.push.services.mozilla.com/wpush/v2/abc")).toBe(true);
    expect(knownPushService("http://fcm.googleapis.com/fcm/send/abc")).toBe(false);
    expect(knownPushService("https://169.254.169.254/latest/meta-data")).toBe(false);
    expect(knownPushService("https://googleapis.com.evil.example/x")).toBe(false);
  });
});

describe("sign-in protection", () => {
  it("locks a guessing address without locking out the staff's own phones", async () => {
    const stranger = { ip: "203.0.113.9", device: null };
    for (let i = 0; i < LIMITS.ip; i++) {
      expect(await loginAllowed(db, stranger, NOW)).toBe(true);
      await recordLoginFail(db, stranger, NOW);
    }
    expect(await loginAllowed(db, stranger, NOW)).toBe(false);
    expect(await loginAllowed(db, { ip: "198.51.100.1", device: null }, NOW)).toBe(true);
    expect(await loginAllowed(db, stranger, new Date(NOW.getTime() + LIMITS.windowMs + 1000))).toBe(true);

    // Many addresses guessing at once: strangers are stopped together and the owner is told, known devices carry on.
    for (let i = 0; i < LIMITS.strangers; i++) await recordLoginFail(db, { ip: `198.51.100.${i}`, device: null }, NOW);
    expect(await loginAllowed(db, { ip: "192.0.2.77", device: null }, NOW)).toBe(false);
    expect(await loginAllowed(db, { ip: "192.0.2.77", device: "dev-1" }, NOW)).toBe(true);
    expect((await db.select().from(notices)).filter((n) => n.kind === "login_locked" && n.audience === "owner")).toHaveLength(1);
  });

  it("finds staff by PIN and ignores removed people", async () => {
    expect((await staffByPin(db, "1234"))?.id).toBe(ownerId);
    expect(await staffByPin(db, "12")).toBeUndefined();
    await db.update(staff).set({ active: false }).where(eq(staff.id, ownerId));
    expect(await staffByPin(db, "1234")).toBeUndefined();
  });

  it("keeps the two kinds of signed cookie apart", () => {
    const session = signSession({ staffId: 1, storeId: 1, role: "owner", name: "o", v: 3, exp: Date.now() + 60_000 });
    expect(readSession(session)?.v).toBe(3);
    expect(readDevice(session)).toBeNull();
    const dev = signDevice(Date.now());
    expect(readDevice(dev.token)).toBe(dev.id);
    expect(readSession(dev.token)).toBeNull();
    expect(readSession(session.slice(0, -2) + "xx")).toBeNull();
  });

  it("limits how often one visitor may submit, and trusts only the proxy's own entry", () => {
    resetLimits();
    for (let i = 0; i < 3; i++) expect(allow("k", 3, 1000, 100)).toBe(true);
    expect(allow("k", 3, 1000, 200)).toBe(false);
    expect(allow("other", 3, 1000, 200)).toBe(true);
    expect(allow("k", 3, 1000, 1200)).toBe(true);
    const h = (v: Record<string, string>) => ({ get: (k: string) => v[k] ?? null });
    expect(clientIp(h({ "x-forwarded-for": "1.1.1.1, 203.0.113.5" }))).toBe("203.0.113.5");
    expect(clientIp(h({}))).toBe("");
  });
});

describe("backup", () => {
  // A copy of a server is covered in server.test.ts.
  it.skipIf(SERVER)("writes a copy that opens as a database with the orders in it, once a day, and keeps two weeks", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaisen-backup-"));
    try {
      const order = await paidOrder();
      expect(await backupDue(db, TZ, NOW)).toBe(true);
      const info = await runBackup(db, TZ, NOW, dir);
      expect(info?.file).toBe("kaisen-20261222-1400.tar.gz");
      expect(await backupDue(db, TZ, new Date(NOW.getTime() + 3600_000))).toBe(false);
      // Next day: not before four in the morning, then yes.
      expect(await backupDue(db, TZ, new Date("2026-12-22T19:00:00Z"))).toBe(false);
      expect(await backupDue(db, TZ, new Date("2026-12-22T20:30:00Z"))).toBe(true);

      const blob = new Blob([fs.readFileSync(path.join(dir, info!.file))]);
      const restored = new PGlite({ loadDataDir: blob });
      const r = await restored.query<{ code: string; status: string }>("select code, status from orders");
      expect(r.rows).toEqual([{ code: order.code, status: "confirmed" }]);
      await restored.close();

      for (let d = 1; d <= 16; d++) await runBackup(db, TZ, new Date(NOW.getTime() + d * 86400_000), dir);
      const kept = fs.readdirSync(dir).filter((f) => f.endsWith(".tar.gz")).sort();
      expect(kept).toHaveLength(14);
      expect(kept[0]).toBe("kaisen-20261225-1400.tar.gz");
      expect(fs.readdirSync(dir).some((f) => f.endsWith(".part"))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("arrivals", () => {
  it("plans the next arrival on the same weekdays, in the first week that still lies ahead", async () => {
    const [b] = await db.select().from(batches);
    const cut = b.cutoffAt.getTime();
    const day = 86400_000;
    const soon = nextBatchPlan(b, TZ, new Date(cut - day));
    expect(new Date(soon.arriveDate).getTime() - new Date(b.arriveDate).getTime()).toBe(7 * day);
    expect(soon.fulfilDates).toHaveLength(b.fulfilDates.length);
    expect(soon.cutoffLocal.slice(11)).toBe("20:00");
    // Three weeks later nobody has opened one: the plan skips the weeks already gone.
    const late = nextBatchPlan(b, TZ, new Date(cut + 20 * day));
    expect(new Date(late.arriveDate).getTime() - new Date(b.arriveDate).getTime()).toBe(21 * day);
  });

  it("opens the next arrival with the same limits and will not drop a day that has orders", async () => {
    const [b] = await db.select().from(batches);
    const order = await paidOrder();
    const nb = await openBatch(db, storeId, TZ, nextBatchPlan(b, TZ, NOW), ownerId);
    const old = await db.select().from(batchItems).where(eq(batchItems.batchId, b.id));
    const fresh = await db.select().from(batchItems).where(eq(batchItems.batchId, nb.id));
    expect(fresh.map((i) => [i.productId, i.quota, i.reserved]).sort()).toEqual(old.map((i) => [i.productId, i.quota, 0]).sort());

    const plan = { nameZh: "改名", nameEn: "Renamed", arriveDate: b.arriveDate, cutoffLocal: "2026-12-23T21:30", fulfilDates: b.fulfilDates.filter((d) => d !== order.fulfilDate) };
    expect(await code(() => editBatch(db, storeId, TZ, b.id, plan, ownerId))).toBe(plan.fulfilDates.length ? "batch_date_in_use" : "bad_batch");
    await editBatch(db, storeId, TZ, b.id, { ...plan, fulfilDates: b.fulfilDates }, ownerId);
    const [after] = await db.select().from(batches).where(eq(batches.id, b.id));
    expect(after.nameZh).toBe("改名");
    expect(after.cutoffAt.toISOString()).toBe("2026-12-23T13:30:00.000Z");
    expect(await code(() => editBatch(db, storeId + 1, TZ, b.id, plan, ownerId))).toBe("no_batch");
  });
});

describe("changing an order's time", () => {
  it("moves a paid order to another slot or day the store offers, and nothing else", async () => {
    const order = await paidOrder();
    await rescheduleOrder(db, storeId, order.id, order.fulfilDate, "17:00-20:00", staffId, NOW);
    const [moved] = await db.select().from(orders).where(eq(orders.id, order.id));
    expect(moved.slot).toBe("17:00-20:00");
    expect(await code(() => rescheduleOrder(db, storeId, order.id, order.fulfilDate, "03:00-04:00", staffId, NOW))).not.toBe("no_error");
    expect(await code(() => rescheduleOrder(db, storeId, order.id, "2026-12-01", "17:00-20:00", staffId, NOW))).not.toBe("no_error");
    // 14:00 today: the 12:00-14:00 slot is over, the evening one is not.
    expect(await code(() => rescheduleOrder(db, storeId, order.id, "2026-12-22", "12:00-14:00", staffId, NOW))).toBe("bad_slot");
    await rescheduleOrder(db, storeId, order.id, "2026-12-22", "17:00-20:00", staffId, NOW);
    const { order: unpaid } = await placeOrder(db, "kaisen", pre({ phone: "012-555 0122" }), NOW);
    expect(await code(() => rescheduleOrder(db, storeId, unpaid.id, order.fulfilDate, "17:00-20:00", staffId, NOW))).toBe("bad_status");
  });
});

describe("photo upload", () => {
  it("re-encodes a photo to web size, drops what a phone adds, and refuses anything that is not a picture", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaisen-up-"));
    const before = process.env.DATA_DIR;
    process.env.DATA_DIR = dir;
    try {
      const photo = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#c33" } })
        .withExif({ IFD0: { Copyright: "phone owner" } }).jpeg().toBuffer();
      const url = await saveImage(photo);
      expect(isOwnImage(url)).toBe(true);
      const meta = await sharp(readUpload(url.slice(3))!).metadata();
      expect([meta.format, meta.width, meta.height, meta.exif]).toEqual(["webp", 1600, 1067, undefined]);
      await expect(saveImage(Buffer.from("<script>alert(1)</script>"))).rejects.toThrow();
      expect(readUpload("../session.key")).toBeNull();
      expect(isOwnImage("/img/buri.jpg")).toBe(true);
      expect(isOwnImage("https://example.com/a.jpg")).toBe(false);
      expect(isOwnImage("/u/../../etc/passwd")).toBe(false);
      expect(isOwnImage("javascript:alert(1)")).toBe(false);
    } finally {
      if (before === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = before;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
