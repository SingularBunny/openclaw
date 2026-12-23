import { expect, it } from "vitest";
import type { UsageSavings } from "../../../../src/shared/usage-savings.js";
import { mountView } from "./view-render.test-support.ts";
import { UsageSavingsSection } from "./view-savings.tsx";

function savings(overrides: Partial<UsageSavings> = {}): UsageSavings {
  return {
    reference: { provider: "anthropic", model: "claude-opus-5-5" },
    actualCost: 2,
    referenceCost: 11,
    avoidedCost: 9,
    pricingComplete: true,
    byModel: [
      {
        provider: "anthropic",
        model: "claude-haiku-5-5",
        tokens: 1_000_000,
        actualCost: 1,
        referenceCost: 10,
        avoidedCost: 9,
      },
      {
        provider: "anthropic",
        model: "claude-opus-5-5",
        tokens: 100_000,
        actualCost: 1,
        referenceCost: 1,
        avoidedCost: 0,
      },
    ],
    daily: [
      { date: "2026-12-20", actualCost: 1, avoidedCost: 4 },
      { date: "2026-12-21", actualCost: 1, avoidedCost: 5 },
    ],
    ...overrides,
  };
}

it("shows the avoided cost, the reference-model assumption, and the per-model breakdown", () => {
  const { container } = mountView(() => UsageSavingsSection({ savings: savings() }));
  const body = container.textContent ?? "";
  expect(body).toContain("$9.00"); // net avoided cost headline
  expect(body).toContain("Opus 5.5"); // stated counterfactual reference
  expect(body).toContain("18%"); // actual $2 of the $11 all-on-Opus baseline
  expect(body).toContain("claude-haiku-5-5"); // breakdown legend
  // The reference model itself (zero avoidance) is dropped from the legend.
  expect(container.querySelectorAll(".usage-savings-legend li")).toHaveLength(1);
  // The honest framing note is always present; no partial-pricing caveat when complete.
  expect(container.querySelector(".usage-savings-note")).not.toBeNull();
  expect(container.querySelector(".usage-savings-note--warn")).toBeNull();
});

it("surfaces the partial-pricing caveat when reference pricing is incomplete", () => {
  const { container } = mountView(() =>
    UsageSavingsSection({ savings: savings({ pricingComplete: false }) }),
  );
  expect(container.querySelector(".usage-savings-note--warn")).not.toBeNull();
});
