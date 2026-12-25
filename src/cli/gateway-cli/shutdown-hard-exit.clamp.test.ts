import { expect, it } from "vitest";
import { clampHardExitTimerDelayMs } from "./shutdown-hard-exit.js";

it("clamps a hard-exit delay into Node's safe timer range (N61)", () => {
  const MAX = 2_147_483_647;
  // The TimeoutStopSec=infinity budget (~MAX) plus the watchdog grace overflowed to a 1ms kill.
  expect(clampHardExitTimerDelayMs(MAX + 2_000)).toBe(MAX);
  expect(clampHardExitTimerDelayMs(Number.POSITIVE_INFINITY)).toBe(MAX);
  expect(clampHardExitTimerDelayMs(MAX)).toBe(MAX);
  // Ordinary budgets pass through (floored, non-negative).
  expect(clampHardExitTimerDelayMs(25_000)).toBe(25_000);
  expect(clampHardExitTimerDelayMs(25_000.7)).toBe(25_000);
  expect(clampHardExitTimerDelayMs(0)).toBe(0);
  expect(clampHardExitTimerDelayMs(-5)).toBe(0);
  expect(clampHardExitTimerDelayMs(Number.NaN)).toBe(MAX);
});
