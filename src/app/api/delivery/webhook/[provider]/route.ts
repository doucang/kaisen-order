import { getDb } from "@/db/client";
import { processCourierWebhook } from "@/core/delivery";

/** Courier companies call this when a delivery changes: driver found, collected, delivered, cancelled. */
export async function POST(req: Request, ctx: RouteContext<"/api/delivery/webhook/[provider]">) {
  const { provider } = await ctx.params;
  const raw = await req.text();
  const { http, result } = await processCourierWebhook(await getDb(), provider, raw, req.headers, new URL(req.url).pathname);
  return Response.json({ result }, { status: http });
}
