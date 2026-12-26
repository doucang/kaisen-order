import { readUpload } from "@/core/uploads";

/** An uploaded photo. Its name never changes meaning, so phones may keep it for good. */
export async function GET(_req: Request, ctx: RouteContext<"/u/[name]">) {
  const bytes = readUpload((await ctx.params).name);
  if (!bytes) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(bytes), { headers: { "Content-Type": "image/webp", "Cache-Control": "public, max-age=31536000, immutable" } });
}
