import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { readSession, signSession, type Session } from "@/core/auth";

const COOKIE = "ks_staff";
export type Role = Session["role"];

export async function getSession(): Promise<Session | null> {
  return readSession((await cookies()).get(COOKIE)?.value);
}

/** Every staff page and every staff action starts here. */
export async function requireStaff(roles: Role[] = ["owner", "staff"]): Promise<Session> {
  const s = await getSession();
  if (!s) redirect("/admin/login");
  if (!roles.includes(s.role)) redirect(s.role === "driver" ? "/driver" : "/admin/login");
  return s;
}

export async function startSession(s: Omit<Session, "exp">) {
  const days = 7;
  // Mark the cookie https-only whenever the site is reached over https. On a plain-http
  // address (a trial on the local network) a https-only cookie would never be sent back.
  const https = (await headers()).get("x-forwarded-proto")?.split(",")[0].trim() === "https";
  (await cookies()).set(COOKIE, signSession({ ...s, exp: Date.now() + days * 86400_000 }), {
    httpOnly: true, sameSite: "lax", secure: https, path: "/", maxAge: days * 86400,
  });
}

export async function endSession() {
  (await cookies()).delete(COOKIE);
}
