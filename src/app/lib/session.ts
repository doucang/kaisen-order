import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { staff } from "@/db/schema";
import { readDevice, readSession, signDevice, signSession, type Session } from "@/core/auth";

const COOKIE = "ks_staff";
const DEVICE = "ks_dev";
export type Role = Session["role"];

/**
 * Who is signed in, checked against the staff list each time: someone who was
 * removed, or whose PIN was changed, is signed out everywhere at once.
 */
export async function getSession(): Promise<Session | null> {
  const s = readSession((await cookies()).get(COOKIE)?.value);
  if (!s) return null;
  const db = await getDb();
  const [me] = await db.select({ active: staff.active, ver: staff.sessionVer, role: staff.role, name: staff.name, storeId: staff.storeId })
    .from(staff).where(eq(staff.id, s.staffId));
  if (!me || !me.active || me.role === "driver" || me.ver !== (s.v ?? 1)) return null;
  return { ...s, role: me.role, name: me.name, storeId: me.storeId };
}

/** Every staff page and every staff action starts here. */
export async function requireStaff(roles: Role[] = ["owner", "staff"]): Promise<Session> {
  const s = await getSession();
  if (!s) redirect("/admin/login");
  if (!roles.includes(s.role)) redirect("/admin/login");
  return s;
}

// Mark cookies https-only whenever the site is reached over https. On a plain-http
// address (a trial on the local network) a https-only cookie would never be sent back.
async function overHttps(): Promise<boolean> {
  return (await headers()).get("x-forwarded-proto")?.split(",")[0].trim() === "https";
}

export async function startSession(s: Omit<Session, "exp">) {
  const days = 7;
  (await cookies()).set(COOKIE, signSession({ ...s, exp: Date.now() + days * 86400_000 }), {
    httpOnly: true, sameSite: "lax", secure: await overHttps(), path: "/", maxAge: days * 86400,
  });
}

export async function endSession() {
  (await cookies()).delete(COOKIE);
}

/** The mark of a device that has signed in before, if this one carries it. */
export async function knownDevice(): Promise<string | null> {
  return readDevice((await cookies()).get(DEVICE)?.value);
}

/** Leave the mark after a successful sign-in. */
export async function rememberDevice() {
  if (await knownDevice()) return;
  const days = 180;
  (await cookies()).set(DEVICE, signDevice(Date.now(), days).token, {
    httpOnly: true, sameSite: "lax", secure: await overHttps(), path: "/admin", maxAge: days * 86400,
  });
}

/** The address the visitor typed, as the proxy passes it on: "https://shop.example.com". */
export async function siteOrigin(): Promise<string> {
  const h = await headers();
  const host = (h.get("x-forwarded-host") ?? h.get("host") ?? "").split(",")[0].trim();
  const proto = h.get("x-forwarded-proto")?.split(",")[0].trim() || "http";
  return host ? `${proto}://${host}` : "";
}
