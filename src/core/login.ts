import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db/client";
import { loginFails, staff, stores } from "@/db/schema";
import { verifyPin } from "./auth";
import { notify } from "./notify";
import { localParts } from "./time";

const MIN = 60_000;

/**
 * How many wrong PINs are tolerated. A device that has signed in before is
 * counted by itself, so strangers guessing PINs can lock out other strangers
 * but never the staff's own phones.
 */
export const LIMITS = {
  windowMs: 10 * MIN,
  /** One address, not yet known. */
  ip: 5,
  /** One known device. */
  device: 8,
  deviceDay: 40,
  /** Every unknown device together. */
  strangers: 20,
  strangersDay: 100,
};

export interface Caller { ip: string; device: string | null }

async function count(db: DB, since: Date, ...conds: Parameters<typeof and>) {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(loginFails).where(and(gt(loginFails.at, since), ...conds));
  return n;
}

/** May this caller try a PIN right now? */
export async function loginAllowed(db: DB, who: Caller, now = new Date()): Promise<boolean> {
  const recent = new Date(now.getTime() - LIMITS.windowMs);
  const day = new Date(now.getTime() - 24 * 60 * MIN);
  if (who.device) {
    return (await count(db, recent, eq(loginFails.device, who.device))) < LIMITS.device
      && (await count(db, day, eq(loginFails.device, who.device))) < LIMITS.deviceDay;
  }
  return (await count(db, recent, isNull(loginFails.device), eq(loginFails.ip, who.ip))) < LIMITS.ip
    && (await count(db, recent, isNull(loginFails.device))) < LIMITS.strangers
    && (await count(db, day, isNull(loginFails.device))) < LIMITS.strangersDay;
}

/** Note a wrong PIN. When strangers have used up their allowance, the owners are told. */
export async function recordLoginFail(db: DB, who: Caller, now = new Date()) {
  await db.insert(loginFails).values({ at: now, ip: who.ip.slice(0, 80), device: who.device });
  if (who.device) return;
  const recent = await count(db, new Date(now.getTime() - LIMITS.windowMs), isNull(loginFails.device));
  const day = await count(db, new Date(now.getTime() - 24 * 60 * MIN), isNull(loginFails.device));
  if (recent !== LIMITS.strangers && day !== LIMITS.strangersDay) return;
  for (const s of await db.select({ id: stores.id, settings: stores.settings }).from(stores)) {
    const local = localParts(now, s.settings.timezone);
    await notify(db, {
      storeId: s.id, audience: "owner", kind: "login_locked", title: "有人在连续试后台的登录密码",
      body: "没登录过的设备已经暂时不能再试。你和店员登录过的手机不受影响。如果不是自己人，建议在“设置”里把密码改成 8 位。",
      url: "/admin?tab=settings", dedupe: `login_locked:${s.id}:${local.date}:${Math.floor(local.minutes / 60)}`,
    });
  }
}

/** The active staff member this PIN belongs to, if any. Sign-in is by PIN alone. */
export async function staffByPin(db: DB, pin: string) {
  if (!/^\d{4,8}$/.test(pin)) return undefined;
  // Deliveries go by courier now; driver sign-ins from the earlier version no longer open anything.
  const all = (await db.select().from(staff).where(eq(staff.active, true))).filter((s) => s.role !== "driver");
  return all.find((s) => verifyPin(pin, s.pinHash));
}
