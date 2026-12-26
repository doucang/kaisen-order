"use client";
import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

/**
 * Keeps a staff page current without anyone reloading it, and draws attention
 * when the number of orders waiting on staff goes up: a new paid order, or
 * one that needs a decision.
 */
export default function Live({ everyMs, waiting }: { everyMs: number; waiting?: number }) {
  const router = useRouter();
  const seen = useRef(waiting ?? 0);
  useEffect(() => {
    const id = setInterval(() => { if (!document.hidden) router.refresh(); }, everyMs);
    const onShow = () => { if (!document.hidden) router.refresh(); };
    document.addEventListener("visibilitychange", onShow);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", onShow); };
  }, [router, everyMs]);
  useEffect(() => {
    if (waiting == null) return;
    if (waiting > seen.current) {
      try {
        navigator.vibrate?.([200, 100, 200]);
        const ctx = new AudioContext();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = 880;
        gain.gain.value = 0.2;
        osc.connect(gain).connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.35);
      } catch { /* sound needs an earlier tap on the page; the title still changes */ }
    }
    seen.current = waiting;
    document.title = waiting > 0 ? `(${waiting}) 有单要处理` : "店里后台";
  }, [waiting]);
  return null;
}
