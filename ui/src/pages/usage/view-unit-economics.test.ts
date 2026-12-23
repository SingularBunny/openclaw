import { expect, it } from "vitest";
import type { SessionsUsageAggregates } from "../../../../src/shared/usage-types.js";
import { mountView } from "./view-render.test-support.ts";
import { UsageUnitEconomics } from "./view-unit-economics.tsx";

function daily(entries: Array<{ date: string; tokens: number; cost: number }>): SessionsUsageAggregates["daily"] {
  return entries.map((e) => ({ ...e, messages: 0, toolCalls: 0, errors: 0 }));
}

it("renders effective cost per session and per 1M tokens plus a daily trend", () => {
  const { container } = mountView(() =>
    UsageUnitEconomics({
      daily: daily([
        { date: "2026-12-20", tokens: 400_000, cost: 4 },
        { date: "2026-12-21", tokens: 600_000, cost: 6 },
      ]),
      totalCost: 10,
      totalTokens: 1_000_000,
      sessionCount: 5,
    }),
  );
  const body = container.textContent ?? "";
  expect(body).toContain("$2.00"); // cost per session: $10 / 5
  expect(body).toContain("$10.00"); // price per 1M tokens: $10 / 1M * 1M
  // Two days with tokens → two trend bars.
  expect(container.querySelectorAll(".usage-unit-spark-bar")).toHaveLength(2);
});

it("omits the trend when there is a single data point", () => {
  const { container } = mountView(() =>
    UsageUnitEconomics({
      daily: daily([{ date: "2026-12-20", tokens: 1_000_000, cost: 10 }]),
      totalCost: 10,
      totalTokens: 1_000_000,
      sessionCount: 2,
    }),
  );
  expect(container.querySelectorAll(".usage-unit-spark-bar")).toHaveLength(0);
  expect(container.textContent ?? "").toContain("$5.00"); // cost per session: $10 / 2
});
