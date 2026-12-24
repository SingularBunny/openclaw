import { SUBAGENT_ENDED_REASON_COMPLETE } from "./subagent-lifecycle-events.js";
import type { SubagentRunRecord } from "./subagent-registry.types.js";

export const shouldSuspendPendingFinalDelivery = (entry: SubagentRunRecord) =>
  entry.expectsCompletionMessage === true &&
  entry.endedReason === SUBAGENT_ENDED_REASON_COMPLETE &&
  entry.execution.outcome?.status === "ok";

type DeferredCleanupDecision =
  | {
      kind: "defer-descendants";
      delayMs: number;
    }
  | {
      kind: "give-up";
      reason: "expiry" | "permanent_failure";
      retryCount?: number;
    }
  | {
      kind: "retry";
      retryCount: number;
      resumeDelayMs?: number;
    };

/**
 * Fork (N55): retry just after a usage limit resets, not on the ordinary backoff. The margin
 * covers clock drift the same way N20's direct-turn hold does.
 */
export const USAGE_LIMIT_RESET_MARGIN_MS = 60_000;

/** The reset a usage-limited provider gave for this delivery, while it is still in the future. */
function activeUsageLimitPauseUntil(entry: SubagentRunRecord, now: number): number | undefined {
  const resetAt = entry.delivery?.usageLimitResetAt;
  return typeof resetAt === "number" && Number.isFinite(resetAt) && resetAt > now
    ? resetAt
    : undefined;
}

/** Required-delivery retries renew their window; optional delivery expires from completion. */
export function resolveAnnounceDeliveryDeadline(
  entry: SubagentRunRecord,
  now: number,
  expiryMs: number,
): number {
  const delivery = entry.expectsCompletionMessage === true ? entry.delivery : undefined;
  const base =
    delivery?.deadlineAt ??
    (delivery?.windowStartedAt ?? entry.execution.endedAt ?? now) + expiryMs;
  // A usage-limit pause holds the window open until the reset, so the abort timer that reads this
  // deadline does not expire the delivery while the provider is simply refusing new work.
  const pausedUntil = activeUsageLimitPauseUntil(entry, now);
  return pausedUntil === undefined ? base : Math.max(base, pausedUntil + USAGE_LIMIT_RESET_MARGIN_MS);
}

export function resolveDeferredCleanupDecision(params: {
  entry: SubagentRunRecord;
  now: number;
  activeDescendantRuns: number;
  announceExpiryMs: number;
  announceCompletionHardExpiryMs: number;
  deferDescendantDelayMs: number;
  resolveAnnounceRetryDelayMs: (retryCount: number) => number;
}): DeferredCleanupDecision {
  const isCompletionMessageFlow = params.entry.expectsCompletionMessage === true;
  const expiryMs = isCompletionMessageFlow
    ? params.announceCompletionHardExpiryMs
    : params.announceExpiryMs;
  // A usage-limit pause holds delivery open across the reset: it neither expires nor hammers.
  const pausedUntil = activeUsageLimitPauseUntil(params.entry, params.now);
  const expiryExceeded =
    pausedUntil === undefined &&
    params.now >= resolveAnnounceDeliveryDeadline(params.entry, params.now, expiryMs);
  if (isCompletionMessageFlow && params.activeDescendantRuns > 0) {
    if (expiryExceeded) {
      return { kind: "give-up", reason: "expiry" };
    }
    return { kind: "defer-descendants", delayMs: params.deferDescendantDelayMs };
  }

  const retryCount = (params.entry.delivery?.attemptCount ?? 0) + 1;
  if (params.entry.delivery?.disposition === "permanent_failure" || expiryExceeded) {
    return {
      kind: "give-up",
      reason:
        params.entry.delivery?.disposition === "permanent_failure" ? "permanent_failure" : "expiry",
      retryCount,
    };
  }

  const persistedNextAttemptAt = params.entry.delivery?.nextAttemptAt;
  const nextAttemptAt =
    pausedUntil !== undefined
      ? pausedUntil + USAGE_LIMIT_RESET_MARGIN_MS
      : typeof persistedNextAttemptAt === "number" && persistedNextAttemptAt > params.now
        ? persistedNextAttemptAt
        : params.now + params.resolveAnnounceRetryDelayMs(retryCount);

  return {
    kind: "retry",
    retryCount,
    resumeDelayMs: nextAttemptAt - params.now,
  };
}
