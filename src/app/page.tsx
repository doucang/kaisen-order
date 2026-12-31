import { redirect } from "next/navigation";
import { asc } from "drizzle-orm";
import { getDb } from "@/db/client";
import { stores } from "@/db/schema";

export const dynamic = "force-dynamic";

export default async function Home() {
  const db = await getDb();
  const [first] = await db.select({ slug: stores.slug }).from(stores).orderBy(asc(stores.id)).limit(1);
  if (first) redirect(`/${first.slug}`);
  return <main className="wrap"><p>No store has been set up yet.</p></main>;
}
