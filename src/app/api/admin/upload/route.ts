import { getSession } from "@/app/lib/session";
import { MAX_UPLOAD_BYTES, saveImage } from "@/core/uploads";
import { allow } from "@/core/ratelimit";

/** The owner uploads a photo for a dish or the shop front. Answers with the address the photo is served at. */
export async function POST(req: Request) {
  const s = await getSession();
  if (!s || s.role !== "owner") return Response.json({ error: "signin" }, { status: 401 });
  // A form on another site cannot post here: the browser says where the request came from.
  const origin = req.headers.get("origin");
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(",")[0].trim();
  if (origin && new URL(origin).host !== host) return Response.json({ error: "origin" }, { status: 403 });
  if (!allow(`upload:${s.staffId}`, 60, 10 * 60_000)) return Response.json({ error: "slow_down" }, { status: 429 });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_UPLOAD_BYTES + 100_000) return Response.json({ error: "too_big" }, { status: 413 });
  let file: FormDataEntryValue | null;
  try {
    file = (await req.formData()).get("file");
  } catch {
    return Response.json({ error: "bad_image" }, { status: 400 });
  }
  if (!(file instanceof File) || file.size === 0) return Response.json({ error: "bad_image" }, { status: 400 });
  if (file.size > MAX_UPLOAD_BYTES) return Response.json({ error: "too_big" }, { status: 413 });
  try {
    return Response.json({ url: await saveImage(Buffer.from(await file.arrayBuffer())) });
  } catch {
    return Response.json({ error: "bad_image" }, { status: 400 });
  }
}
