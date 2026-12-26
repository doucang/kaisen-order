/** Runs once when the server starts: begins the housekeeping loop (see src/core/scheduler.ts). */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // `next build` starts servers of its own to render pages; nothing should run there.
  if (process.env.NEXT_PHASE === "phase-production-build" || process.env.KAISEN_SCHEDULER === "off") return;
  const { startScheduler } = await import("./core/scheduler");
  startScheduler();
}
