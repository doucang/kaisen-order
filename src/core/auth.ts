import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataPath } from "./paths";

export function hashPin(pin: string): string {
  const salt = crypto.randomBytes(8).toString("hex");
  return salt + ":" + crypto.scryptSync(pin, salt, 32).toString("hex");
}

export function verifyPin(pin: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const got = crypto.scryptSync(pin, salt, 32);
  const want = Buffer.from(hash, "hex");
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

let cached: string | undefined;

/**
 * Key that signs staff sessions. On a real deployment it must be set as
 * SESSION_SECRET. A local run with the embedded database makes its own random
 * key and keeps it in the data folder, so there is never a shared default.
 */
function secret(): string {
  if (cached) return cached;
  const env = process.env.SESSION_SECRET;
  if (env) return (cached = env);
  if (process.env.DATABASE_URL) throw new Error("SESSION_SECRET must be set");
  const file = dataPath("session.key");
  try {
    cached = fs.readFileSync(file, "utf8").trim();
  } catch {
    cached = crypto.randomBytes(32).toString("hex");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, cached, { mode: 0o600 });
  }
  return cached;
}

/** `v` is the staff member's session version when they signed in; a PIN change raises it. */
export interface Session { staffId: number; storeId: number; role: "owner" | "staff" | "driver"; name: string; exp: number; v?: number }

/** `purpose` keeps one kind of signed value from being accepted as another. */
function sign(body: string, purpose: string): string {
  return crypto.createHmac("sha256", secret()).update(purpose + body).digest("base64url");
}

function open<T extends { exp: number }>(token: string | undefined, purpose: string, now: number): T | null {
  if (!token) return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const want = sign(body, purpose);
  if (mac.length !== want.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return null;
  try {
    const v = JSON.parse(Buffer.from(body, "base64url").toString()) as T;
    return v.exp > now ? v : null;
  } catch {
    return null;
  }
}

const seal = (v: object, purpose: string) => {
  const body = Buffer.from(JSON.stringify(v)).toString("base64url");
  return body + "." + sign(body, purpose);
};

export const signSession = (s: Session): string => seal(s, "");
export const readSession = (token: string | undefined, now = Date.now()): Session | null => open<Session>(token, "", now);

/**
 * A mark left on a phone or computer once someone has signed in on it. It
 * opens nothing by itself: it only tells the sign-in page that this device is
 * not a stranger, so strangers guessing PINs cannot lock the staff out.
 */
export function signDevice(now = Date.now(), days = 180): { id: string; token: string } {
  const id = crypto.randomBytes(9).toString("base64url");
  return { id, token: seal({ d: id, exp: now + days * 86400_000 }, "device:") };
}
export function readDevice(token: string | undefined, now = Date.now()): string | null {
  return open<{ d: string; exp: number }>(token, "device:", now)?.d ?? null;
}
