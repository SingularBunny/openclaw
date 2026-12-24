import { expect, it } from "vitest";
import { createSubagentRunRecord } from "../../subagent-test-fixtures.test-helpers.js";
import {
  resolveAnnounceDeliveryDeadline,
  resolveDeferredCleanupDecision,
  USAGE_LIMIT_RESET_MARGIN_MS,
} from "./subagent-registry-cleanup.js";
import type { SubagentRunRecord } from "./subagent-registry.types.js";

type EntryOverrides = Omit<Partial<SubagentRunRecord>, "execution"> & { endedAt?: number };
const now = 2_000;
function decide({ endedAt = 1_000, ...overrides }: EntryOverrides = {}, activeDescendantRuns = 0) {
  return resolveDeferredCleanupDecision({
    entry: createSubagentRunRecord({
      runId: "run-1",
      endedAt,
      expectsCompletionMessage: true,
      ...overrides,
    }),
    now,
    activeDescendantRuns,
    announceExpiryMs: 5 * 60_000,
    announceCompletionHardExpiryMs: 30 * 60_000,
    deferDescendantDelayMs: 1_000,
    resolveAnnounceRetryDelayMs: (retryCount) => retryCount * 1_000,
  });
}

it("defers completion-message cleanup while descendants are pending", () => {
  expect(decide({}, 2)).toEqual({ kind: "defer-descendants", delayMs: 1_000 });
});

it("hard-expires completion cleanup when descendants never settle", () => {
  expect(decide({ endedAt: now - 30 * 60_000 }, 1)).toEqual({ kind: "give-up", reason: "expiry" });
});

it("honors a redriven completion at its delivery deadline", () => {
  const decision = decide({
    endedAt: now - 60 * 60_000,
    delivery: { status: "pending", windowStartedAt: now - 1_000, deadlineAt: now },
  });
  expect(decision.kind).toBe("give-up");
});

it.each([true, false])("backs off settled cleanup (completion required=%s)", (required) => {
  expect(
    decide({
      expectsCompletionMessage: required,
      delivery: { status: required ? "pending" : "not_required", attemptCount: 1 },
    }),
  ).toEqual({ kind: "retry", retryCount: 2, resumeDelayMs: 2_000 });
});

it("waits for a usage-limit reset instead of expiring the delivery (N55)", () => {
  expect(
    decide({
      endedAt: now - 60 * 60_000, // well past the hard completion expiry
      delivery: { status: "pending", usageLimitResetAt: now + 90 * 60_000 },
    }),
  ).toEqual({
    kind: "retry",
    retryCount: 1,
    resumeDelayMs: 90 * 60_000 + USAGE_LIMIT_RESET_MARGIN_MS,
  });
});

it("schedules the usage-limit retry at the reset, not on the backoff (N55)", () => {
  expect(
    decide({
      delivery: { status: "pending", attemptCount: 3, usageLimitResetAt: now + 600_000 },
    }),
  ).toEqual({
    kind: "retry",
    retryCount: 4,
    resumeDelayMs: 600_000 + USAGE_LIMIT_RESET_MARGIN_MS,
  });
});

it("resumes ordinary expiry once the usage-limit reset is in the past (N55)", () => {
  expect(
    decide({
      endedAt: now - 60 * 60_000,
      delivery: { status: "pending", usageLimitResetAt: now - 1 },
    }),
  ).toEqual({ kind: "give-up", reason: "expiry", retryCount: 1 });
});

it("still gives up on a permanent failure even while usage-limit paused (N55)", () => {
  expect(
    decide({
      delivery: {
        status: "pending",
        disposition: "permanent_failure",
        usageLimitResetAt: now + 600_000,
      },
    }),
  ).toEqual({ kind: "give-up", reason: "permanent_failure", retryCount: 1 });
});

it("extends the delivery deadline to the usage-limit reset (N55)", () => {
  const entry = createSubagentRunRecord({
    runId: "run-2",
    endedAt: now - 60 * 60_000,
    expectsCompletionMessage: true,
    delivery: { status: "pending", usageLimitResetAt: now + 90 * 60_000 },
  });
  expect(resolveAnnounceDeliveryDeadline(entry, now, 30 * 60_000)).toBe(
    now + 90 * 60_000 + USAGE_LIMIT_RESET_MARGIN_MS,
  );
});

it("keeps the ordinary deadline when no usage-limit pause is active (N55)", () => {
  const entry = createSubagentRunRecord({
    runId: "run-3",
    endedAt: now,
    expectsCompletionMessage: true,
    delivery: { status: "pending" },
  });
  expect(resolveAnnounceDeliveryDeadline(entry, now, 30 * 60_000)).toBe(now + 30 * 60_000);
});
