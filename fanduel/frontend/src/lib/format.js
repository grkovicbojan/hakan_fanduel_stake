// Formatting shared by the pages.

/** "3h 05m 09s" until the start, "Started", or "—" when unknown. */
export function formatRemainingToStart(startTimeIso, nowMs) {
  if (!startTimeIso) return "—";
  const target = new Date(startTimeIso).getTime();
  if (!Number.isFinite(target)) return "—";
  const diffMs = target - nowMs;
  if (diffMs <= 0) return "Started";
  const totalSec = Math.floor(diffMs / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${h}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`;
}
