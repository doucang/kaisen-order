import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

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
 * key and keeps it in .data/, so there is never a shared default.
 */
function secret(): string {
  if (cached) return cached;
  const env = process.env.SESSION_SECRET;
  if (env) return (cached = env);
  if (process.env.DATABASE_URL) throw new Error("SESSION_SECRET must be set");
  const file = path.join(process.cwd(), ".data", "session.key");
  try {
    cached = fs.readFileSync(file, "utf8").trim();
  } catch {
    cached = crypto.randomBytes(32).toString("hex");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, cached, { mode: 0o600 });
  }
  return cached;
}

export interface Session { staffId: number; storeId: number; role: "owner" | "staff" | "driver"; name: string; exp: number }

export function signSession(s: Session): string {
  const body = Buffer.from(JSON.stringify(s)).toString("base64url");
  return body + "." + crypto.createHmac("sha256", secret()).update(body).digest("base64url");
}

export function readSession(token: string | undefined, now = Date.now()): Session | null {
  if (!token) return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const want = crypto.createHmac("sha256", secret()).update(body).digest("base64url");
  if (mac.length !== want.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString()) as Session;
    return s.exp > now ? s : null;
  } catch {
    return null;
  }
}
