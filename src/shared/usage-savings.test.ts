import { describe, expect, it } from "vitest";
import type {
  CostUsageTotals,
  SessionDailyModelUsage,
  SessionModelUsage,
} from "../infra/session-cost-usage.types.js";
import { computeUsageSavings } from "./usage-savings.js";

const REFERENCE = { provider: "anthropic", model: "claude-opus-5-5" };

function totals(partial: Partial<CostUsageTotals>): CostUsageTotals {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    totalCost: 0,
    inputCost: 0,
    outputCost: 0,
    cacheReadCost: 0,
    cacheWriteCost: 0,
    missingCostEntries: 0,
    ...partial,
  };
}

function model(
  provider: string,
  name: string,
  totalTokens: number,
  totalCost: number,
): SessionModelUsage {
  return { provider, model: name, count: 1, totals: totals({ totalTokens, totalCost }) };
}

// Fake reference pricing: a flat blended rate of $10 per million tokens on Opus,
// independent of the originating provider (the provider is passed for parity with
// production, which resolves the reference model under the row's own provider).
const opusRate = (_provider: string | undefined, t: CostUsageTotals): number =>
  (t.totalTokens * 10) / 1_000_000;

describe("computeUsageSavings", () => {
  it("returns undefined when there is no model usage", () => {
    expect(computeUsageSavings([], [], REFERENCE, opusRate)).toBeUndefined();
  });

  it("reprices cheaper models at the reference and reports net monetary avoidance", () => {
    // haiku: 1,000,000 tokens actually cost $1; on Opus they would cost $10 → avoided $9.
    const byModel = [model("anthropic", "claude-haiku-5-5", 1_000_000, 1)];
    const result = computeUsageSavings(byModel, [], REFERENCE, opusRate);
    expect(result).toBeDefined();
    expect(result!.actualCost).toBeCloseTo(1);
    expect(result!.referenceCost).toBeCloseTo(10);
    expect(result!.avoidedCost).toBeCloseTo(9);
    expect(result!.pricingComplete).toBe(true);
    expect(result!.byModel).toHaveLength(1);
    expect(result!.byModel[0]!.avoidedCost).toBeCloseTo(9);
  });

  it("treats the reference model itself as zero avoidance (no self-reprice)", () => {
    // Opus priced differently than the fake rate must NOT create phantom avoidance.
    const byModel = [model("anthropic", "claude-opus-5-5", 1_000_000, 10)];
    const result = computeUsageSavings(byModel, [], REFERENCE, opusRate)!;
    expect(result.byModel[0]!.avoidedCost).toBeCloseTo(0);
    expect(result.avoidedCost).toBeCloseTo(0);
  });

  it("matches the reference by model regardless of provider (claude-cli vs anthropic)", () => {
    // The fleet runs Opus via claude-cli; it must still count as the reference (zero
    // avoidance), not be repriced against the anthropic reference provider.
    const byModel = [model("claude-cli", "claude-opus-5-5", 1_000_000, 42)];
    const result = computeUsageSavings(byModel, [], REFERENCE, opusRate)!;
    expect(result.byModel[0]!.avoidedCost).toBeCloseTo(0);
    expect(result.avoidedCost).toBeCloseTo(0);
  });

  it("reports a negative contribution for models pricier than the reference", () => {
    // A model whose actual cost ($20) exceeds the Opus reprice ($10): honest negative.
    const byModel = [model("other", "premium", 1_000_000, 20)];
    const result = computeUsageSavings(byModel, [], REFERENCE, opusRate)!;
    expect(result.byModel[0]!.avoidedCost).toBeCloseTo(-10);
    expect(result.avoidedCost).toBeCloseTo(-10);
  });

  it("flags pricingComplete=false and claims no avoidance when reference pricing is unavailable", () => {
    const byModel = [model("anthropic", "claude-haiku-5-5", 1_000_000, 1)];
    const result = computeUsageSavings(byModel, [], REFERENCE, () => undefined)!;
    expect(result.pricingComplete).toBe(false);
    expect(result.avoidedCost).toBeCloseTo(0);
    expect(result.byModel[0]!.avoidedCost).toBeCloseTo(0);
  });

  it("sorts byModel by avoided cost descending", () => {
    const byModel = [
      model("anthropic", "claude-haiku-5-5", 1_000_000, 1), // avoided 9
      model("anthropic", "claude-sonnet-5-5", 1_000_000, 4), // avoided 6
    ];
    const result = computeUsageSavings(byModel, [], REFERENCE, opusRate)!;
    expect(result.byModel.map((r) => r.model)).toEqual([
      "claude-haiku-5-5",
      "claude-sonnet-5-5",
    ]);
  });

  it("allocates daily avoidance proportional to each model's daily cost and sums to the headline", () => {
    const byModel = [model("anthropic", "claude-haiku-5-5", 1_000_000, 1)]; // avoided 9
    const modelDaily: SessionDailyModelUsage[] = [
      { date: "2026-12-20", provider: "anthropic", model: "claude-haiku-5-5", tokens: 250_000, cost: 0.25, count: 1 },
      { date: "2026-12-21", provider: "anthropic", model: "claude-haiku-5-5", tokens: 750_000, cost: 0.75, count: 1 },
    ];
    const result = computeUsageSavings(byModel, modelDaily, REFERENCE, opusRate)!;
    expect(result.daily).toHaveLength(2);
    // 25% / 75% split of the $9 avoided
    expect(result.daily[0]!.avoidedCost).toBeCloseTo(2.25);
    expect(result.daily[1]!.avoidedCost).toBeCloseTo(6.75);
    const dailySum = result.daily.reduce((s, d) => s + d.avoidedCost, 0);
    expect(dailySum).toBeCloseTo(result.avoidedCost);
  });
});
