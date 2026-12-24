// Fork (N55): a usage-limit rejection seen while delivering a finished subagent's result to its
// parent is a PAUSE until the limit resets, not a permanent failure to retry until the announce
// TTL expires. Shared classification with N20's direct-turn hold: the provider's own live
// "rejected until resetAt" is authoritative and vendor-neutral, never a scraped error message. A
// provider error that carries a retry hint is only a fallback for the window before the rate-limit
// snapshot is recorded.
import { resolveUsageProviderId } from "./provider-usage.shared.js";
import type { UsageProviderId } from "./provider-usage.types.js";

export type UsageLimitPause = { resetAt: number };

type RateLimitSnapshot = { status: string; resetAt?: number };

/** Follow an error's `cause` chain this far; a genuine graph never nests deeper. */
const MAX_ERROR_CAUSE_DEPTH = 5;
// A limit rejection, told apart from gateway drain/suspend — both surface as UNAVAILABLE, but only
// a limit names a limit or a quota.
const USAGE_LIMIT_MESSAGE =
  /\b(?:usage|rate)[ -]?limit\b|\blimit reached\b|\bquota\b|hit your .*\blimit\b/i;

function errorGraph(error: unknown): unknown[] {
  const graph: unknown[] = [];
  let current = error;
  for (let depth = 0; depth < MAX_ERROR_CAUSE_DEPTH && current != null; depth += 1) {
    graph.push(current);
    current = (current as { cause?: unknown }).cause;
  }
  return graph;
}

function resetFromUsageLimitError(error: unknown, now: number): number | undefined {
  for (const candidate of errorGraph(error)) {
    const record = candidate as {
      code?: unknown;
      gatewayCode?: unknown;
      message?: unknown;
      retryAfterMs?: unknown;
    };
    const code = typeof record.gatewayCode === "string" ? record.gatewayCode : record.code;
    if (code !== "UNAVAILABLE") {
      continue;
    }
    const message = typeof record.message === "string" ? record.message : "";
    if (!USAGE_LIMIT_MESSAGE.test(message)) {
      continue;
    }
    const retryAfterMs = record.retryAfterMs;
    if (typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
      return now + retryAfterMs;
    }
  }
  return undefined;
}

/**
 * How long delivery to a usage-limited provider should pause, or undefined when this is not a
 * usage-limit pause. The provider's live "rejected until resetAt" wins; a provider error carrying a
 * retry hint stands in only until that snapshot is recorded. Never returns a reset already past.
 */
export function resolveUsageLimitPause(params: {
  provider?: string;
  error?: unknown;
  rateLimits?: ReadonlyMap<UsageProviderId, RateLimitSnapshot>;
  now?: number;
}): UsageLimitPause | undefined {
  const now = params.now ?? Date.now();
  const provider = params.provider ? resolveUsageProviderId(params.provider) : undefined;
  const snapshot = provider ? params.rateLimits?.get(provider) : undefined;
  if (
    snapshot?.status === "rejected" &&
    typeof snapshot.resetAt === "number" &&
    Number.isFinite(snapshot.resetAt) &&
    snapshot.resetAt > now
  ) {
    return { resetAt: snapshot.resetAt };
  }
  const fromError = resetFromUsageLimitError(params.error, now);
  if (fromError !== undefined && fromError > now) {
    return { resetAt: fromError };
  }
  return undefined;
}
