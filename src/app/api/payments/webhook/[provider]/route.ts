import { getDb } from "@/db/client";
import { processWebhook } from "@/payments/webhook";

/** Payment companies call this server-to-server. It is the only way an online order becomes paid. */
export async function POST(req: Request, ctx: RouteContext<"/api/payments/webhook/[provider]">) {
  const { provider } = await ctx.params;
  const raw = await req.text();
  const { http, result } = await processWebhook(await getDb(), provider, raw, req.headers);
  return Response.json({ result }, { status: http });
}
