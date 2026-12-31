/**
 * A small in-memory limiter for public forms: at most `max` calls per key in
 * `windowMs`. It lives in the server process, which is enough to stop one
 * visitor from flooding the shop; limits that must survive a restart (sign-in)
 * are kept in the database instead.
 */
const hits = new Map<string, number[]>();

export function allow(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  const list = (hits.get(key) ?? []).filter((t) => t > now - windowMs);
  const ok = list.length < max;
  if (ok) list.push(now);
  hits.set(key, list);
  if (hits.size > 5000) {
    for (const [k, v] of hits) if (!v.some((t) => t > now - windowMs)) hits.delete(k);
  }
  return ok;
}

/** For tests. */
export const resetLimits = () => hits.clear();

/**
 * The visitor's address as the proxy in front of the site reports it. The
 * last entry is the one our own proxy added; earlier ones can be made up.
 */
export function clientIp(h: { get(name: string): string | null }): string {
  const fwd = h.get("x-forwarded-for")?.split(",").map((x) => x.trim()).filter(Boolean) ?? [];
  return fwd.at(-1) ?? h.get("x-real-ip")?.trim() ?? "";
}
