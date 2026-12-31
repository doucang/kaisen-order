import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { payments } from "@/db/schema";
import { getSession } from "@/app/lib/session";
import { readReceipt } from "@/core/uploads";

/** A customer's payment screenshot. Signed-in staff of the same store only; never cached by anything in between. */
export async function GET(_req: Request, ctx: RouteContext<"/admin/receipt/[name]">) {
  const s = await getSession();
  if (!s) return new Response("Sign in first", { status: 401 });
  const { name } = await ctx.params;
  const db = await getDb();
  const [own] = await db.select({ id: payments.id }).from(payments).where(and(eq(payments.storeId, s.storeId), eq(payments.receipt, name)));
  const bytes = own ? readReceipt(name) : null;
  if (!bytes) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(bytes), { headers: { "Content-Type": "image/webp", "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" } });
}
