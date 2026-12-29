/** Every log line starts with the local time, so a problem can be matched to when someone saw it. */
function stampLogs() {
  const zone = process.env.LOG_TIMEZONE ?? "Asia/Kuala_Lumpur";
  const now = () => new Date().toLocaleString("sv-SE", { timeZone: zone });
  for (const k of ["log", "info", "warn", "error"] as const) {
    const plain = console[k].bind(console);
    console[k] = (...a: unknown[]) => plain(`[${now()}]`, ...a);
  }
}

/** Runs once when the server starts: begins the housekeeping loop (see src/core/scheduler.ts). */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  stampLogs();
  // `next build` starts servers of its own to render pages; nothing should run there.
  if (process.env.NEXT_PHASE === "phase-production-build" || process.env.KAISEN_SCHEDULER === "off") return;
  const { startScheduler } = await import("./core/scheduler");
  startScheduler();
}
