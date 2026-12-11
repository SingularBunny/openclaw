import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearProviderLimitWrapUpForTest,
  notifyProviderLimitReached,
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

  it("holds the turns that took the note, and those the limit cuts off", async () => {
    const hold = vi.fn(async () => {});
    const stop = startUsageLimitWrapUp({
      operations: () => [operation("took", "claude-cli"), operation("refused", "anthropic")],
      steer: async (op) => ({ status: op.key === "took" ? "accepted" : "rejected" }),
      hold,
    });
    near();
    await vi.waitFor(() => expect(hold).toHaveBeenCalledOnce());
    expect(hold.mock.calls[0]?.[0]).toMatchObject({ key: "took" });
    hold.mockClear();
    const event = { provider: "anthropic", limitType: "five_hour" } as const;
    notifyProviderLimitReached({ ...event, resetAt: Date.now() + 1_000 });
    await vi.waitFor(() => expect(hold).toHaveBeenCalledTimes(2));
    hold.mockClear();
    // N20: a reached limit holds for any tier now, the weekly window included, not just the 5h one.
    notifyProviderLimitReached({ ...event, limitType: "seven_day", resetAt: Date.now() + 1_000 });
    await vi.waitFor(() => expect(hold).toHaveBeenCalledTimes(2));
    hold.mockClear();
    // A reset already in the past is ignored, and nothing is held once the wrap-up is stopped.
    notifyProviderLimitReached({ ...event, resetAt: Date.now() - 1_000 });
    stop();
    notifyProviderLimitReached({ ...event, resetAt: Date.now() + 1_000 });
    expect(hold).not.toHaveBeenCalled();
  });
});
