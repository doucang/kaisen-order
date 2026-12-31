"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Re-reads the order every few seconds while it is waiting on payment or staff. */
export default function Refresher({ everyMs }: { everyMs: number }) {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => router.refresh(), everyMs);
    return () => clearInterval(id);
  }, [router, everyMs]);
  return null;
}
