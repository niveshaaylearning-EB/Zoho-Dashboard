export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Skip during `next build` (no long-lived server).
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { startInternalScheduler } = await import("@/lib/scheduler");
  await startInternalScheduler();
}
