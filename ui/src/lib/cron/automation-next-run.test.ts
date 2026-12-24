// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { CronJob } from "../../api/types.ts";
import { automationNextRunDayOffset, resolveAutomationNextRun } from "./automation-next-run.ts";

function job(partial: {
  enabled?: boolean;
  nextRunAtMs?: number | null;
  runningAtMs?: number;
}): CronJob {
  return {
    enabled: partial.enabled ?? true,
    state: {
      ...(partial.nextRunAtMs !== undefined ? { nextRunAtMs: partial.nextRunAtMs } : {}),
      ...(partial.runningAtMs !== undefined ? { runningAtMs: partial.runningAtMs } : {}),
    },
  } as CronJob;
}

describe("resolveAutomationNextRun", () => {
  const now = new Date(2026, 11, 24, 12, 0, 0).getTime();

  it("returns none when there is no job", () => {
    expect(resolveAutomationNextRun(undefined, now)).toEqual({ kind: "none" });
    expect(resolveAutomationNextRun(null, now)).toEqual({ kind: "none" });
  });

  it("returns paused for a disabled job even when a next run is known", () => {
    expect(
      resolveAutomationNextRun(job({ enabled: false, nextRunAtMs: now + 3_600_000 }), now),
    ).toEqual({ kind: "paused" });
  });

  it("returns running while the job is executing", () => {
    expect(resolveAutomationNextRun(job({ runningAtMs: now, nextRunAtMs: now + 10 }), now)).toEqual({
      kind: "running",
    });
  });

  it("returns none for an enabled job without a next run", () => {
    expect(resolveAutomationNextRun(job({ nextRunAtMs: null }), now)).toEqual({ kind: "none" });
    expect(resolveAutomationNextRun(job({}), now)).toEqual({ kind: "none" });
  });

  it("returns the next run with a today day-offset", () => {
    const at = new Date(2026, 11, 24, 18, 0, 0).getTime();
    expect(resolveAutomationNextRun(job({ nextRunAtMs: at }), now)).toEqual({
      kind: "scheduled",
      nextRunAtMs: at,
      dayOffset: 0,
    });
  });

  it("returns a tomorrow day-offset for a next run on the following calendar day", () => {
    const at = new Date(2026, 11, 25, 4, 0, 0).getTime();
    expect(resolveAutomationNextRun(job({ nextRunAtMs: at }), now)).toMatchObject({
      kind: "scheduled",
      dayOffset: 1,
    });
  });
});

describe("automationNextRunDayOffset", () => {
  it("counts calendar days in local time, not 24h windows", () => {
    // 23:30 today → 00:30 tomorrow is one hour apart but a calendar day-offset of 1.
    const late = new Date(2026, 11, 24, 23, 30, 0).getTime();
    const earlyNext = new Date(2026, 11, 25, 0, 30, 0).getTime();
    expect(automationNextRunDayOffset(earlyNext, late)).toBe(1);
  });

  it("is zero within the same calendar day", () => {
    const morning = new Date(2026, 11, 24, 8, 0, 0).getTime();
    const evening = new Date(2026, 11, 24, 22, 0, 0).getTime();
    expect(automationNextRunDayOffset(evening, morning)).toBe(0);
  });
});
