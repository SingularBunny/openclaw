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

/** A provider rejection for reaching a usage/rate limit (not a gateway drain/suspend). */
export function isUsageLimitError(error: unknown): boolean {
  return errorGraph(error).some((candidate) => {
    const record = candidate as { code?: unknown; gatewayCode?: unknown; message?: unknown };
    const code = typeof record.gatewayCode === "string" ? record.gatewayCode : record.code;
    const message = typeof record.message === "string" ? record.message : "";
    return code === "UNAVAILABLE" && USAGE_LIMIT_MESSAGE.test(message);
  });
}

function retryHintReset(error: unknown, now: number): number | undefined {
  for (const candidate of errorGraph(error)) {
    const retryAfterMs = (candidate as { retryAfterMs?: unknown }).retryAfterMs;
    if (typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
      return now + retryAfterMs;
    }
  }
  return undefined;
}

function isRejectedUntil(snapshot: RateLimitSnapshot | undefined, now: number): number | undefined {
  return snapshot?.status === "rejected" &&
    typeof snapshot.resetAt === "number" &&
    Number.isFinite(snapshot.resetAt) &&
    snapshot.resetAt > now
    ? snapshot.resetAt
    : undefined;
}

/** Soonest future reset among providers the live table shows as rejected. */
function soonestRejectedReset(
  rateLimits: ReadonlyMap<UsageProviderId, RateLimitSnapshot> | undefined,
  now: number,
): number | undefined {
  let soonest: number | undefined;
  for (const snapshot of rateLimits?.values() ?? []) {
    const resetAt = isRejectedUntil(snapshot, now);
    if (resetAt !== undefined && (soonest === undefined || resetAt < soonest)) {
      soonest = resetAt;
    }
  }
  return soonest;
}

/**
 * How long delivery to a usage-limited provider should pause, or undefined when this is not a
 * usage-limit pause. The named provider's live "rejected until resetAt" wins. Otherwise, when the
 * error itself confirms a usage limit, the reset comes from the live table (soonest rejected
 * provider) and, only if nothing is recorded yet, from the error's own retry hint. Never returns a
 * reset already past.
 */
export function resolveUsageLimitPause(params: {
  provider?: string;
  error?: unknown;
  rateLimits?: ReadonlyMap<UsageProviderId, RateLimitSnapshot>;
  now?: number;
}): UsageLimitPause | undefined {
  const now = params.now ?? Date.now();
  const provider = params.provider ? resolveUsageProviderId(params.provider) : undefined;
  const providerReset = isRejectedUntil(provider ? params.rateLimits?.get(provider) : undefined, now);
  if (providerReset !== undefined) {
    return { resetAt: providerReset };
  }
  if (!isUsageLimitError(params.error)) {
    return undefined;
  }
  const resetAt = soonestRejectedReset(params.rateLimits, now) ?? retryHintReset(params.error, now);
  return resetAt !== undefined && resetAt > now ? { resetAt } : undefined;
}
