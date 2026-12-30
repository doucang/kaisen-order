import { getDb } from "@/db/client";
import { claimQrPaid } from "@/core/orders";
import { dropReceipt, MAX_UPLOAD_BYTES, saveReceipt } from "@/core/uploads";
import { allow, clientIp } from "@/core/ratelimit";
import { OrderError } from "@/core/types";

/**
 * A customer sends the screenshot of a QR payment from the order page. Whoever
 * holds the order's secret link may send one; it counts as "I have paid" and
 * can be replaced until staff confirm. Only staff can look at it afterwards.
 */
export async function POST(req: Request) {
  const origin = req.headers.get("origin");
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(",")[0].trim();
  if (origin && new URL(origin).host !== host) return Response.json({ error: "origin" }, { status: 403 });
  const ip = clientIp(req.headers);
  if (!(ip ? allow(`receipt:${ip}`, 12, 10 * 60_000) : allow("receipt:unknown", 120, 10 * 60_000))) return Response.json({ error: "slow_down" }, { status: 429 });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_UPLOAD_BYTES + 100_000) return Response.json({ error: "too_big" }, { status: 413 });
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return Response.json({ error: "bad_image" }, { status: 400 });
  }
  const file = form.get("file"), store = String(form.get("store") ?? ""), token = String(form.get("token") ?? "");
  if (!/^[\w-]{1,40}$/.test(store) || !/^[\w-]{8,80}$/.test(token)) return Response.json({ error: "other" }, { status: 400 });
  if (!(file instanceof File) || file.size === 0) return Response.json({ error: "bad_image" }, { status: 400 });
  if (file.size > MAX_UPLOAD_BYTES) return Response.json({ error: "too_big" }, { status: 413 });
  let name: string;
  try {
    name = await saveReceipt(Buffer.from(await file.arrayBuffer()));
  } catch {
    return Response.json({ error: "bad_image" }, { status: 400 });
  }
  try {
    const { replaced } = await claimQrPaid(await getDb(), store, token, new Date(), name);
    dropReceipt(replaced);
    return Response.json({ ok: true });
  } catch (e) {
    dropReceipt(name);
    if (e instanceof OrderError) return Response.json({ error: e.code }, { status: 409 });
    console.error("receipt upload failed", e);
    return Response.json({ error: "other" }, { status: 500 });
  }
}
