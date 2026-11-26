import { afterEach, describe, expect, it } from "vitest";
import {
  clearProviderUsageInvalidationsForTest,
  invalidateProviderUsage,
  invalidateProviderUsageOnBalanceError,
  isInsufficientBalanceMessage,
  maskInvalidatedProviderUsage,
  readProviderUsageInvalidatedAt,
} from "./provider-usage.invalidation.js";

afterEach(() => {
  clearProviderUsageInvalidationsForTest();
});

describe("provider usage invalidation (fork)", () => {
  it.each([
    "InsufficientAccountBalance",
    "Error: insufficient_balance",
    "402 Payment Required",
    "Insufficient Balance",
    "Insufficient credits. Add more using https://openrouter.ai/settings/credits",
    "Your credit balance is too low to access the Anthropic API",
  ])("recognizes an out-of-balance answer: %s", (text) => {
    expect(isInsufficientBalanceMessage(text)).toBe(true);
  });

  it.each(["429 Too Many Requests", "context length exceeded", undefined, 402])(
    "ignores other errors: %s",
    (text) => {
      expect(isInsufficientBalanceMessage(text)).toBe(false);
    },
  );

  it("maps model providers to their usage entry and keeps the latest time", () => {
    invalidateProviderUsage("claude-cli", 20);
    invalidateProviderUsage("anthropic", 10);
    expect(readProviderUsageInvalidatedAt("anthropic")).toBe(20);
    expect(invalidateProviderUsageOnBalanceError("acp-junie", "rate limited")).toBe(false);
    expect(readProviderUsageInvalidatedAt("acp-junie")).toBeUndefined();
  });

  it("shows an invalidated provider as refreshing until a newer snapshot", () => {
    const summary = {
      updatedAt: 1,
      providers: [
        {
          provider: "deepseek",
          displayName: "DeepSeek",
          windows: [],
          billing: [{ type: "balance" as const, label: "Balance", amount: 3, unit: "USD" }],
        },
        { provider: "openrouter", displayName: "OpenRouter", windows: [] },
      ],
    };
    invalidateProviderUsage("deepseek", 100);
    expect(maskInvalidatedProviderUsage(summary, 50).providers).toEqual([
      { provider: "deepseek", displayName: "DeepSeek", windows: [], refreshing: true },
      summary.providers[1],
    ]);
    expect(maskInvalidatedProviderUsage(summary, 150)).toBe(summary);
  });
});
