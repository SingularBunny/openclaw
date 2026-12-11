// Fork (N20): tells the Gateway that a provider's short usage window is about to run out, once per
// window, so running chats can stop on an intermediate result instead of being cut off.
// Thresholds are the ones Claude Code uses for its own note: 95%, 99% on Max 5x, 99.75% on Max 20x.
import type { UsageProviderId, UsageWindow } from "./provider-usage.types.js";

export type ProviderLimitWrapUp = {
  provider: UsageProviderId;
  limitType: string;
  /** Epoch ms when the limit resets. */
  resetAt: number;
};

const DEFAULT_THRESHOLD = 0.95;
const PLAN_THRESHOLDS: ReadonlyMap<string, number> = new Map([
  ["default_claude_max_5x", 0.99],
  ["default_claude_max_20x", 0.9975],
]);
/** Short windows only: a weekly limit can stay near its end for days. */
const SHORT_WINDOWS = new Set(["five_hour", "5h"]);
/** Reset times of one window drift a little between responses. */
const RESET_DRIFT_MS = 5 * 60_000;

type WrapUpState = {
  listeners: Set<(event: ProviderLimitWrapUp) => void>;
  reachedListeners: Set<(event: ProviderLimitWrapUp) => void>;
  notified: Map<string, number>;
  planTiers: Map<string, string>;
};

// Plugin runtimes can load as separate module copies; one process-wide state keeps a single owner.
const STATE_KEY = Symbol.for("openclaw.providerUsage.limitWrapUp");

function wrapUpState(): WrapUpState {
  const holder = globalThis as unknown as Record<PropertyKey, WrapUpState | undefined>;
  return (holder[STATE_KEY] ??= {
    listeners: new Set(),
    reachedListeners: new Set(),
    notified: new Map(),
    planTiers: new Map(),
  });
}

/** Share of the window after which chats wrap up; undefined when `OPENCLAW_LIMIT_WRAPUP_PERCENT` is 0. */
export function resolveLimitWrapUpThreshold(
  planTier: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): number | undefined {
  const raw = env.OPENCLAW_LIMIT_WRAPUP_PERCENT?.trim();
  const percent = raw ? Number(raw) : Number.NaN;
  if (percent === 0) {
    return undefined;
  }
  if (percent > 0 && percent <= 100) {
    return percent / 100;
  }
  return (planTier ? PLAN_THRESHOLDS.get(planTier) : undefined) ?? DEFAULT_THRESHOLD;
}

export function onProviderLimitWrapUp(listener: (event: ProviderLimitWrapUp) => void): () => void {
  const { listeners } = wrapUpState();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The limit itself is reached: the provider refuses work until it resets. */
export function onProviderLimitReached(listener: (event: ProviderLimitWrapUp) => void): () => void {
  const { reachedListeners } = wrapUpState();
  reachedListeners.add(listener);
  return () => reachedListeners.delete(listener);
}

export function notifyProviderLimitReached(event: ProviderLimitWrapUp, now = Date.now()): void {
  // N20: a reached limit is a hard rejection that already carries the concrete reset of the exact
  // tier that stopped the turn, so it is held and resumed for ANY tier (5h, weekly, per-model
  // weekly). The SHORT_WINDOWS restriction belongs only on the pre-emptive threshold path
  // (observeProviderLimitUtilization), where a weekly window hovering near its limit for days
  // would otherwise fire endlessly; a genuine rejection has no such ambiguity.
  if (event.resetAt <= now) {
    return;
  }
  tell(wrapUpState().reachedListeners, event);
}

function tell(
  listeners: ReadonlySet<(event: ProviderLimitWrapUp) => void>,
  event: ProviderLimitWrapUp,
): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // A failed listener must not keep the others from their chats.
    }
  }
}

/** Records how much of a window is used (0..1) and tells the listeners once when it passes the threshold. */
export function observeProviderLimitUtilization(params: {
  provider: UsageProviderId;
  limitType: string;
  utilization: number;
  resetAt: number;
  now?: number;
}): boolean {
  const { provider, limitType, utilization, resetAt } = params;
  const threshold = resolveLimitWrapUpThreshold(wrapUpState().planTiers.get(provider));
  if (
    threshold === undefined ||
    !SHORT_WINDOWS.has(limitType) ||
    !Number.isFinite(resetAt) ||
    resetAt <= (params.now ?? Date.now()) ||
    !(utilization >= threshold)
  ) {
    return false;
  }
  const { listeners, notified } = wrapUpState();
  // One note per provider and window, whichever source reports it first.
  const previous = notified.get(provider);
  if (previous !== undefined && Math.abs(previous - resetAt) <= RESET_DRIFT_MS) {
    return false;
  }
  notified.set(provider, resetAt);
  tell(listeners, { provider, limitType, resetAt });
  return true;
}

/** The same for the windows of a usage summary. */
export function observeProviderUsageWindows(
  snapshots: readonly { provider: UsageProviderId; windows: readonly UsageWindow[] }[],
  now = Date.now(),
): void {
  for (const { provider, windows } of snapshots) {
    for (const { label, usedPercent, resetAt } of windows) {
      if (resetAt !== undefined) {
        observeProviderLimitUtilization({
          provider,
          limitType: label,
          utilization: usedPercent / 100,
          resetAt,
          now,
        });
      }
    }
  }
}

/** The plan a provider's login names; it decides how close to the limit the note comes. */
export function rememberProviderPlanTier(
  provider: UsageProviderId,
  tier: string | undefined,
): void {
  if (tier) {
    wrapUpState().planTiers.set(provider, tier);
  }
}

export function clearProviderLimitWrapUpForTest(): void {
  const state = wrapUpState();
  state.listeners.clear();
  state.reachedListeners.clear();
  state.notified.clear();
  state.planTiers.clear();
}
