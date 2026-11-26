import { resolveUsageProviderId } from "./provider-usage.shared.js";
// Fork: a provider that answers "insufficient balance" (JetBrains `InsufficientAccountBalance`,
// OpenRouter or DeepSeek 402) has a new balance, but usage snapshots are cached for a minute (ACP
// agents' probes for ten), so the sidebar kept showing the old positive balance. A turn that sees
// such an error marks the provider here; usage caches treat older snapshots of it as stale.
import type { ProviderUsageSnapshot, UsageSummary } from "./provider-usage.types.js";

// Plugin runtimes can load as separate module copies; one process-wide map keeps a single owner.
const STATE_KEY = Symbol.for("openclaw.providerUsage.invalidated");

function invalidationState(): Map<string, number> {
  const holder = globalThis as Record<PropertyKey, unknown>;
  const existing = holder[STATE_KEY];
  if (existing instanceof Map) {
    return existing as Map<string, number>;
  }
  const created = new Map<string, number>();
  holder[STATE_KEY] = created;
  return created;
}

const INSUFFICIENT_BALANCE_PATTERN =
  /insufficient[\s_-]*(?:account[\s_-]*)?(?:balance|credits?|funds)|credit balance is too low|out of credits|payment[\s_-]*required/i;

/** True for an error text that says the account ran out of balance or credits. */
export function isInsufficientBalanceMessage(text: unknown): boolean {
  return typeof text === "string" && INSUFFICIENT_BALANCE_PATTERN.test(text.slice(0, 4_000));
}

function usageKey(provider: string): string | undefined {
  const trimmed = provider.trim();
  return trimmed
    ? (resolveUsageProviderId(trimmed, { credentialType: "oauth" }) ?? trimmed)
    : undefined;
}

/** Marks a provider's (or usage source's) cached usage as stale; returns whether it was marked. */
export function invalidateProviderUsage(provider: string, observedAt = Date.now()): boolean {
  const key = usageKey(provider);
  if (!key) {
    return false;
  }
  const state = invalidationState();
  state.set(key, Math.max(state.get(key) ?? 0, observedAt));
  return true;
}

/** Marks the provider's usage stale when `message` says the account ran out of balance. */
export function invalidateProviderUsageOnBalanceError(provider: string, message: unknown): boolean {
  return isInsufficientBalanceMessage(message) && invalidateProviderUsage(provider);
}

/** When the provider's usage was last marked stale, if ever. */
export function readProviderUsageInvalidatedAt(provider: string): number | undefined {
  const key = usageKey(provider);
  return key ? invalidationState().get(key) : undefined;
}

/** True when a snapshot read at `readAt` is older than the provider's last invalidation. */
export function isProviderUsageInvalidatedSince(provider: string, readAt: number): boolean {
  const at = readProviderUsageInvalidatedAt(provider);
  return at !== undefined && at >= readAt;
}

/**
 * The summary without the balances of providers invalidated after it was read: such a provider
 * shows as refreshing until its fresh snapshot arrives, never with the old balance.
 */
export function maskInvalidatedProviderUsage(summary: UsageSummary, readAt: number): UsageSummary {
  if (invalidationState().size === 0) {
    return summary;
  }
  let changed = false;
  const providers = summary.providers.map((snapshot): ProviderUsageSnapshot => {
    if (!isProviderUsageInvalidatedSince(snapshot.provider, readAt)) {
      return snapshot;
    }
    changed = true;
    return {
      provider: snapshot.provider,
      displayName: snapshot.displayName,
      windows: [],
      refreshing: true,
      ...(snapshot.usageOnly ? { usageOnly: true } : {}),
    };
  });
  return changed ? { ...summary, providers } : summary;
}

export function clearProviderUsageInvalidationsForTest(): void {
  invalidationState().clear();
}
