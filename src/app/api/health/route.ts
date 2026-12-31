import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { lastBackup } from "@/core/backup";
import { lastTickAt } from "@/core/scheduler";

export const dynamic = "force-dynamic";

/** For a monitor or a person: is the site up, is its housekeeping running, when was the last backup. Nothing private. */
export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  try {
    const db = await getDb();
    await db.execute(sql`select 1`);
    const tick = lastTickAt();
    const backup = await lastBackup(db);
    return Response.json({
      ok: true, time: new Date().toISOString(),
      housekeepingAt: tick ? new Date(tick).toISOString() : null, backupAt: backup?.at ?? null,
    }, { headers });
  } catch (e) {
    console.error("health check failed", e);
    return Response.json({ ok: false }, { status: 503, headers });
  }
}
