/**
 * The scheduling state an automation chat shows next to its name and in its header (N48). Pure, so
 * the resolver can be unit-tested; the component maps this onto i18n/Intl copy.
 */
export type AutomationNextRun =
  | { kind: "scheduled"; nextRunAtMs: number; dayOffset: number }
  | { kind: "running" }
  | { kind: "paused" }
  | { kind: "none" };

/**
 * The fields the resolver reads, structural so it accepts both the full `CronJob` (chat header) and
 * the `CronCompactJob` the sidebar attention store already holds, without a widening cast.
 */
export type AutomationNextRunJob = {
  enabled: boolean;
  state?: { nextRunAtMs?: number | null; runningAtMs?: number | null } | null;
};

/**
 * Calendar-day distance in LOCAL time from `nowMs` to `nextRunAtMs`: 0 today, 1 tomorrow, -1
 * yesterday. Counts day boundaries, not 24h windows, so 23:30 → 00:30 next day is 1, not 0.
 */
export function automationNextRunDayOffset(nextRunAtMs: number, nowMs: number): number {
  const now = new Date(nowMs);
  const next = new Date(nextRunAtMs);
  const startOfNow = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfNext = new Date(next.getFullYear(), next.getMonth(), next.getDate()).getTime();
  return Math.round((startOfNext - startOfNow) / 86_400_000);
}

/** Resolve what an automation chat should display for its next run; mirrors the hovercard's gating. */
export function resolveAutomationNextRun(
  job: AutomationNextRunJob | null | undefined,
  nowMs: number,
): AutomationNextRun {
  if (!job) {
    return { kind: "none" };
  }
  const runningAtMs = job.state?.runningAtMs;
  if (typeof runningAtMs === "number" && Number.isFinite(runningAtMs)) {
    return { kind: "running" };
  }
  if (!job.enabled) {
    return { kind: "paused" };
  }
  const nextRunAtMs = job.state?.nextRunAtMs;
  if (nextRunAtMs == null || !Number.isFinite(nextRunAtMs)) {
    return { kind: "none" };
  }
  return { kind: "scheduled", nextRunAtMs, dayOffset: automationNextRunDayOffset(nextRunAtMs, nowMs) };
}
