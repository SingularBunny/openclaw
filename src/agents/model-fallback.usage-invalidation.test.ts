import { afterEach, expect, it, vi } from "vitest";
import {
  clearProviderUsageInvalidationsForTest,
  readProviderUsageInvalidatedAt,
} from "../infra/provider-usage.invalidation.js";
import { FailoverError } from "./failover-error.js";
import { runWithModelFallback } from "./model-fallback-runner.js";

vi.mock("../plugins/provider-failover.js", () => ({
  classifyProviderFailoverSignalWithPlugin: () => undefined,
}));

afterEach(() => {
  clearProviderUsageInvalidationsForTest();
});

// Fork: a provider that answered "insufficient balance" (OpenRouter or DeepSeek 402) has a new
// balance; its cached usage must not keep the old positive one in the sidebar.
it.each([
  ["billing", "402 Insufficient Balance", true],
  ["rate_limit", "429 Too Many Requests", false],
] as const)("a %s failure marks the provider's usage stale: %s", async (reason, message, stale) => {
  const run = vi
    .fn()
    .mockRejectedValueOnce(
      new FailoverError(message, { reason, provider: "openrouter", model: "fixture-model" }),
    )
    .mockResolvedValueOnce("ok");
  const result = await runWithModelFallback({
    cfg: undefined,
    provider: "openrouter",
    model: "fixture-model",
    manifestPlugins: [],
    fallbacksOverride: ["deepseek/fixture-model"],
    run,
  });
  expect(result.result).toBe("ok");
  expect(readProviderUsageInvalidatedAt("openrouter") !== undefined).toBe(stale);
  expect(readProviderUsageInvalidatedAt("deepseek")).toBeUndefined();
});
