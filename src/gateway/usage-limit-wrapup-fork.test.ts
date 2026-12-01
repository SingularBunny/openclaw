import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearProviderLimitWrapUpForTest,
  observeProviderLimitUtilization,
} from "../infra/provider-usage.limit-wrapup.js";
import { startUsageLimitWrapUp, USAGE_LIMIT_WRAPUP_TEXT } from "./usage-limit-wrapup-fork.js";

const operation = (key: string, provider?: string, result: unknown = null) => ({
  key,
  result,
  ...(provider ? { toolAuthorityRoute: { provider, model: "m" } } : {}),
});

describe("usage limit wrap-up", () => {
  afterEach(() => clearProviderLimitWrapUpForTest());
  const near = () =>
    observeProviderLimitUtilization({
      provider: "anthropic",
      limitType: "five_hour",
      utilization: 1,
      resetAt: Date.now() + 3_600_000,
    });

  it("asks only the running turns of that provider, the Claude CLI ones included", async () => {
    const steer = vi.fn(async () => ({ status: "accepted" as const }));
    const stop = startUsageLimitWrapUp({
      operations: () => [
        operation("cli", "claude-cli"),
        operation("api", "anthropic"),
        operation("other", "groq"),
        operation("unknown"),
        operation("done", "claude-cli", { kind: "completed" }),
      ],
      steer,
    });
    near();
    await vi.waitFor(() => expect(steer).toHaveBeenCalledTimes(2));
    expect(steer.mock.calls.map(([op]) => op.key)).toEqual(["cli", "api"]);
    expect(steer.mock.calls[0]?.[1]).toBe(USAGE_LIMIT_WRAPUP_TEXT);
    stop();
  });

  it("goes on with the other turns when one cannot take the note", async () => {
    const warn = vi.fn();
    const steer = vi.fn(async (op: { key: string }) => {
      if (op.key === "a") {
        throw new Error("no input");
      }
      return { status: "accepted" as const };
    });
    const stop = startUsageLimitWrapUp({
      operations: () => [operation("a", "claude-cli"), operation("b", "claude-cli")],
      steer,
      warn,
    });
    near();
    await vi.waitFor(() => expect(steer).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
    stop();
  });

  it("asks nobody after it is stopped", () => {
    const steer = vi.fn(async () => ({ status: "accepted" as const }));
    startUsageLimitWrapUp({ operations: () => [operation("a", "claude-cli")], steer })();
    near();
    expect(steer).not.toHaveBeenCalled();
  });
});
