import { afterEach, describe, expect, it } from "vitest";
import {
  clearProviderLimitWrapUpForTest,
  notifyProviderLimitReached,
  onProviderLimitReached,
  onProviderLimitWrapUp,
  observeProviderLimitUtilization,
  observeProviderUsageWindows,
  rememberProviderPlanTier,
  resolveLimitWrapUpThreshold,
} from "./provider-usage.limit-wrapup.js";

const NOW = Date.parse("2026-12-01T06:00:00Z");
const RESET = NOW + 40 * 60_000;
const near = { provider: "anthropic", limitType: "five_hour", resetAt: RESET, now: NOW } as const;

describe("provider limit wrap-up", () => {
  afterEach(() => {
    clearProviderLimitWrapUpForTest();
    delete process.env.OPENCLAW_LIMIT_WRAPUP_PERCENT;
  });

  it("takes the threshold from the plan, and from the environment when it is set", () => {
    expect(resolveLimitWrapUpThreshold(undefined)).toBe(0.95);
    expect(resolveLimitWrapUpThreshold("default_claude_max_5x")).toBe(0.99);
    expect(resolveLimitWrapUpThreshold("default_claude_max_20x")).toBe(0.9975);
    process.env.OPENCLAW_LIMIT_WRAPUP_PERCENT = "80";
    expect(resolveLimitWrapUpThreshold("default_claude_max_20x")).toBe(0.8);
    process.env.OPENCLAW_LIMIT_WRAPUP_PERCENT = "0";
    expect(resolveLimitWrapUpThreshold(undefined)).toBeUndefined();
    for (const bad of ["abc", "-5", "101"]) {
      process.env.OPENCLAW_LIMIT_WRAPUP_PERCENT = bad;
      expect(resolveLimitWrapUpThreshold(undefined)).toBe(0.95);
    }
  });

  it("tells the listeners once per window, at the threshold", () => {
    const seen: unknown[] = [];
    const stop = onProviderLimitWrapUp((event) => seen.push(event));
    observeProviderLimitUtilization({ ...near, utilization: 0.94 });
    expect(seen).toEqual([]);
    observeProviderLimitUtilization({ ...near, utilization: 0.95 });
    observeProviderLimitUtilization({ ...near, utilization: 0.99 });
    expect(seen).toEqual([{ provider: "anthropic", limitType: "five_hour", resetAt: RESET }]);
    observeProviderLimitUtilization({ ...near, resetAt: RESET + 5 * 3_600_000, utilization: 1 });
    expect(seen).toHaveLength(2);
    stop();
    observeProviderLimitUtilization({ ...near, provider: "openai", utilization: 1 });
    expect(seen).toHaveLength(2);
  });

  it("ignores long windows, a passed reset, a small reset drift and broken numbers", () => {
    const seen: unknown[] = [];
    onProviderLimitWrapUp((event) => seen.push(event));
    observeProviderLimitUtilization({ ...near, limitType: "seven_day", utilization: 1 });
    observeProviderLimitUtilization({ ...near, resetAt: NOW - 1, utilization: 1 });
    observeProviderLimitUtilization({ ...near, utilization: Number.NaN });
    expect(seen).toEqual([]);
    observeProviderLimitUtilization({ ...near, utilization: 1 });
    observeProviderLimitUtilization({ ...near, resetAt: RESET + 30_000, utilization: 1 });
    expect(seen).toHaveLength(1);
  });

  it("uses the plan of the provider once it is known", () => {
    const seen: unknown[] = [];
    onProviderLimitWrapUp((event) => seen.push(event));
    rememberProviderPlanTier("anthropic", "default_claude_max_20x");
    observeProviderLimitUtilization({ ...near, utilization: 0.99 });
    expect(seen).toEqual([]);
    observeProviderLimitUtilization({ ...near, utilization: 0.998 });
    expect(seen).toHaveLength(1);
  });

  it("reads the short windows of any provider from a usage summary", () => {
    const seen: { provider: string }[] = [];
    onProviderLimitWrapUp((event) => seen.push(event));
    observeProviderUsageWindows(
      [
        { provider: "minimax", windows: [{ label: "5h", usedPercent: 96, resetAt: RESET }] },
        { provider: "zai", windows: [{ label: "Week", usedPercent: 100, resetAt: RESET }] },
        { provider: "openai", windows: [{ label: "5h", usedPercent: 99 }] },
      ],
      NOW,
    );
    expect(seen.map(({ provider }) => provider)).toEqual(["minimax"]);
  });

  it("holds a reached limit for any tier, not just short windows (N20)", () => {
    // A hard rejection carries its own concrete future reset, so — unlike the pre-emptive
    // threshold path, which stays short-only because weekly windows hover near their limit for
    // days — a reached weekly/Opus limit must be held and resumed, not dropped.
    const seen: unknown[] = [];
    const stop = onProviderLimitReached((event) => seen.push(event));
    notifyProviderLimitReached({ provider: "anthropic", limitType: "seven_day", resetAt: RESET }, NOW);
    notifyProviderLimitReached({ provider: "anthropic", limitType: "seven_day_opus", resetAt: RESET }, NOW);
    notifyProviderLimitReached({ provider: "anthropic", limitType: "five_hour", resetAt: RESET }, NOW);
    // A reset already in the past is still ignored.
    notifyProviderLimitReached({ provider: "anthropic", limitType: "seven_day", resetAt: NOW - 1 }, NOW);
    expect(seen).toEqual([
      { provider: "anthropic", limitType: "seven_day", resetAt: RESET },
      { provider: "anthropic", limitType: "seven_day_opus", resetAt: RESET },
      { provider: "anthropic", limitType: "five_hour", resetAt: RESET },
    ]);
    stop();
  });

  it("keeps telling the other listeners when one throws", () => {
    const seen: unknown[] = [];
    onProviderLimitWrapUp(() => {
      throw new Error("boom");
    });
    onProviderLimitWrapUp((event) => seen.push(event));
    observeProviderLimitUtilization({ ...near, utilization: 1 });
    expect(seen).toHaveLength(1);
  });
});
