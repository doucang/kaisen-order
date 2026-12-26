import { generateVAPIDKeys, sendNotification, WebPushError } from "web-push";
import type { DB } from "@/db/client";
import { kv } from "@/db/schema";
import { kvGet, kvSet } from "./kv";

export interface PushTarget { endpoint: string; p256dh: string; auth: string }
export interface Vapid { publicKey: string; privateKey: string; subject: string }
/** gone: the device has unsubscribed and is forgotten. failed: worth another try. */
export type PushResult = "ok" | "gone" | "failed";
export type PushSender = (to: PushTarget, payload: string, vapid: Vapid) => Promise<PushResult>;

/** The push services of the browsers staff use. Anything else is refused, so the server only ever calls these. */
const SERVICES = [/(^|\.)googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.push\.apple\.com$/, /\.notify\.windows\.com$/];

export function knownPushService(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    return u.protocol === "https:" && SERVICES.some((r) => r.test(u.hostname));
  } catch {
    return false;
  }
}

/** Sends one message through the browser's push service. The content is encrypted for the device. */
export const webPushSender: PushSender = async (to, payload, vapid) => {
  try {
    await sendNotification({ endpoint: to.endpoint, keys: { p256dh: to.p256dh, auth: to.auth } }, payload, {
      vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
      // A phone that was switched off still gets the message for a few hours; after that it is old news.
      TTL: 4 * 3600, urgency: "high", timeout: 10_000,
    });
    return "ok";
  } catch (e) {
    const status = e instanceof WebPushError ? e.statusCode : 0;
    if (status === 404 || status === 410) return "gone";
    console.warn("push not delivered", status || (e instanceof Error ? e.message : e));
    return "failed";
  }
};

/**
 * The key pair that proves to the push services that a message comes from
 * this site. Made on first use and kept in the database, so it survives
 * restarts; VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY override it.
 */
export async function vapid(db: DB): Promise<Vapid> {
  const env = { publicKey: process.env.VAPID_PUBLIC_KEY?.trim(), privateKey: process.env.VAPID_PRIVATE_KEY?.trim() };
  let keys = env.publicKey && env.privateKey ? { publicKey: env.publicKey, privateKey: env.privateKey } : await kvGet<{ publicKey: string; privateKey: string }>(db, "vapid");
  if (!keys) {
    // Two requests at once must end up with the same pair: the first one written wins.
    await db.insert(kv).values({ key: "vapid", value: generateVAPIDKeys() }).onConflictDoNothing();
    keys = (await kvGet<{ publicKey: string; privateKey: string }>(db, "vapid"))!;
  }
  // The push services want to know who is sending: the site's own address, noted when a device subscribes.
  const subject = process.env.PUSH_SUBJECT?.trim() || (await kvGet<string>(db, "site_origin")) || "https://kaisen-order.invalid";
  return { ...keys, subject };
}

/** Remember the address the site is reached at, from a request that came in over https. */
export async function noteSiteOrigin(db: DB, origin: string) {
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin) || /^https:\/\/(localhost|127\.|\[)/i.test(origin)) return;
  if ((await kvGet<string>(db, "site_origin")) !== origin) await kvSet(db, "site_origin", origin);
}
