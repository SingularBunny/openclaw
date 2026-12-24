// @vitest-environment node
import { describe, expect, it } from "vitest";
import { resolveUsageProviderId } from "./provider-usage.shared.ts";
import { resolveUsageLimitPause } from "./usage-limit-pause.ts";

const PROVIDER = "anthropic";
const KEY = resolveUsageProviderId(PROVIDER);
const NOW = 1_000_000;

function rateLimits(entry?: { status: string; resetAt?: number }) {
  const map = new Map<ReturnType<typeof resolveUsageProviderId>, { status: string; resetAt?: number }>();
  if (entry) {
    map.set(KEY, entry);
  }
  return map;
}

describe("resolveUsageLimitPause", () => {
  it("pauses until the reset when the provider is rejected with a future reset", () => {
    expect(
      resolveUsageLimitPause({
        provider: PROVIDER,
        rateLimits: rateLimits({ status: "rejected", resetAt: NOW + 3_600_000 }),
        now: NOW,
      }),
    ).toEqual({ resetAt: NOW + 3_600_000 });
  });

  it("does not pause while the provider is still allowed (not rejected)", () => {
    expect(
      resolveUsageLimitPause({
        provider: PROVIDER,
        rateLimits: rateLimits({ status: "allowed_warning", resetAt: NOW + 3_600_000 }),
        now: NOW,
      }),
    ).toBeUndefined();
  });

  it("does not pause when the reset is already in the past", () => {
    expect(
      resolveUsageLimitPause({
        provider: PROVIDER,
        rateLimits: rateLimits({ status: "rejected", resetAt: NOW - 1 }),
        now: NOW,
      }),
    ).toBeUndefined();
  });

  it("does not pause without a provider or a snapshot", () => {
    expect(resolveUsageLimitPause({ rateLimits: rateLimits(), now: NOW })).toBeUndefined();
    expect(resolveUsageLimitPause({ provider: PROVIDER, rateLimits: rateLimits(), now: NOW })).toBeUndefined();
  });

  it("falls back to a usage-limit error's retry hint when no snapshot is recorded yet", () => {
    const error = Object.assign(new Error("You've hit your 5-hour limit; resets 4am"), {
      code: "UNAVAILABLE",
      retryAfterMs: 1_800_000,
    });
    expect(resolveUsageLimitPause({ provider: PROVIDER, error, now: NOW })).toEqual({
      resetAt: NOW + 1_800_000,
    });
  });

  it("ignores an UNAVAILABLE error that is not a usage limit (gateway draining)", () => {
    const error = Object.assign(new Error("gateway is draining for restart"), {
      code: "UNAVAILABLE",
      retryAfterMs: 60_000,
    });
    expect(resolveUsageLimitPause({ provider: PROVIDER, error, now: NOW })).toBeUndefined();
  });

  it("finds the usage-limit rejection through an error cause chain", () => {
    const inner = Object.assign(new Error("rate limit reached"), {
      gatewayCode: "UNAVAILABLE",
      retryAfterMs: 900_000,
    });
    const outer = Object.assign(new Error("subagent completion delivery failed"), { cause: inner });
    expect(resolveUsageLimitPause({ provider: PROVIDER, error: outer, now: NOW })).toEqual({
      resetAt: NOW + 900_000,
    });
  });

  it("sources the reset from the live rate-limit table when the error has no retry hint", () => {
    const error = Object.assign(new Error("usage limit reached"), { code: "UNAVAILABLE" });
    expect(
      resolveUsageLimitPause({
        error,
        rateLimits: rateLimits({ status: "rejected", resetAt: NOW + 2_700_000 }),
        now: NOW,
      }),
    ).toEqual({ resetAt: NOW + 2_700_000 });
  });

  it("does not pause for a non-limit error even when some provider is rate-limited", () => {
    const error = new Error("subagent transcript conflict");
    expect(
      resolveUsageLimitPause({
        error,
        rateLimits: rateLimits({ status: "rejected", resetAt: NOW + 2_700_000 }),
        now: NOW,
      }),
    ).toBeUndefined();
  });

  it("prefers the authoritative snapshot reset over the error's retry hint", () => {
    const error = Object.assign(new Error("usage limit reached"), {
      code: "UNAVAILABLE",
      retryAfterMs: 60_000,
    });
    expect(
      resolveUsageLimitPause({
        provider: PROVIDER,
        error,
        rateLimits: rateLimits({ status: "rejected", resetAt: NOW + 3_600_000 }),
        now: NOW,
      }),
    ).toEqual({ resetAt: NOW + 3_600_000 });
  });
});
