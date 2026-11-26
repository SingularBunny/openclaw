import type { AuthProfileStore } from "../../agents/auth-profiles.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import {
  isProviderUsageInvalidatedSince,
  maskInvalidatedProviderUsage,
} from "../../infra/provider-usage.invalidation.js";
import { loadProviderUsageSummary } from "../../infra/provider-usage.load.js";
import { PROVIDER_USAGE_TIMEOUT_MS } from "../../infra/provider-usage.shared.js";
import { hasPluginUsageSources } from "../../infra/provider-usage.sources.js";
import type {
  ProviderUsageSnapshot,
  UsageProviderId,
  UsageSummary,
} from "../../infra/provider-usage.types.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { trackAsyncWork } from "../../shared/async-work-scope.js";
import { formatForLog } from "../ws-log.js";
import {
  clearProviderUsageRuntimeSnapshot,
  getProviderUsageRuntimeSnapshot,
} from "./provider-usage-runtime.js";

const log = createSubsystemLogger("provider-usage-cache");
const DEFAULT_USAGE_CACHE_TTL_MS = 60_000;
// Fork: a usage source still reading (an ACP agent probe) is asked again this soon.
const REFRESHING_USAGE_CACHE_TTL_MS = 5_000;

export type ProviderUsageStatus = Pick<
  ProviderUsageSnapshot,
  "windows" | "summary" | "plan" | "billing" | "accountEmail"
>;

type ProviderUsageCacheIdentity = {
  agentDir: string;
  configRef: OpenClawConfig;
  credentialKey: string;
  providerKey: string;
};

type ProviderUsageCacheEntry = ProviderUsageCacheIdentity & {
  refreshedAt: number;
  summary: UsageSummary;
  usageByProvider: Map<string, ProviderUsageStatus>;
};

type ProviderUsageRefresh = ProviderUsageCacheIdentity & {
  promise: Promise<UsageSummary>;
};

// models.authStatus polls refreshable credentials; usage.status polls every usage provider.
// Both read on one page load, so each agent keeps one entry per provider set.
const usageCacheByAgentId = new Map<string, Map<string, ProviderUsageCacheEntry>>();
const usageRefreshByAgentId = new Map<string, Map<string, ProviderUsageRefresh>>();

function agentEntries<T>(byAgentId: Map<string, Map<string, T>>, agentId: string) {
  let entries = byAgentId.get(agentId);
  if (!entries) {
    entries = new Map();
    byAgentId.set(agentId, entries);
  }
  return entries;
}

export function clearModelAuthStatusUsageCache(): void {
  usageCacheByAgentId.clear();
  usageRefreshByAgentId.clear();
  clearProviderUsageRuntimeSnapshot();
}

function scopeProviderUsageCredentialKey(
  credentialKey: string,
  providerIds: readonly UsageProviderId[],
): string {
  // models.authStatus fingerprints every direct provider. Scope that evidence to
  // this fetch set so usage.status can share the same credential-bound snapshot.
  // SAFETY: fingerprintProviderUsageCredentials always serializes this shape.
  const parsed = JSON.parse(credentialKey) as {
    direct: Array<[string, string | null]>;
    [key: string]: unknown;
  };
  const providers = new Set(providerIds);
  return JSON.stringify({
    ...parsed,
    direct: parsed.direct.filter(
      ([provider, fingerprint]) => providers.has(provider) && fingerprint !== null,
    ),
  });
}

function mapProviderUsage(usage: UsageSummary, previous?: Map<string, ProviderUsageStatus>) {
  const usageByProvider = new Map<string, ProviderUsageStatus>();
  for (const snap of usage.providers) {
    // Auth status has no usage-error field. Keep its last quota while usage.status
    // still receives the provider's error in the unmodified summary.
    const retained = snap.error ? previous?.get(snap.provider) : undefined;
    if (retained) {
      usageByProvider.set(snap.provider, retained);
      continue;
    }
    usageByProvider.set(snap.provider, {
      windows: snap.windows,
      ...(snap.summary ? { summary: snap.summary } : {}),
      ...(snap.plan ? { plan: snap.plan } : {}),
      ...(snap.billing?.length ? { billing: snap.billing } : {}),
      ...(snap.accountEmail ? { accountEmail: snap.accountEmail } : {}),
    });
  }
  return usageByProvider;
}

function retainLastGoodOnTimeout(
  summary: UsageSummary,
  lastGood: UsageSummary | undefined,
): UsageSummary {
  if (!lastGood) {
    return summary;
  }
  const lastGoodByProvider = new Map(
    lastGood.providers
      .filter((provider) => provider.error === undefined)
      .map((provider) => [provider.provider, provider]),
  );
  const retainedLastGood = summary.providers.some(
    (provider) => provider.error === "Timeout" && lastGoodByProvider.has(provider.provider),
  );
  return {
    ...summary,
    updatedAt: retainedLastGood ? lastGood.updatedAt : summary.updatedAt,
    providers: summary.providers.map((provider) =>
      provider.error === "Timeout"
        ? (lastGoodByProvider.get(provider.provider) ?? provider)
        : provider,
    ),
  };
}

function scheduleProviderUsageRefresh(
  params: ProviderUsageCacheIdentity & {
    agentId: string;
    authStore?: AuthProfileStore;
    providerIds: UsageProviderId[];
    previous?: ProviderUsageCacheEntry;
  },
): Promise<UsageSummary> {
  const isCurrent = () =>
    usageRefreshByAgentId.get(params.agentId)?.get(params.providerKey) === refresh;
  const active = usageRefreshByAgentId.get(params.agentId)?.get(params.providerKey);
  if (
    active?.agentDir === params.agentDir &&
    active.configRef === params.configRef &&
    active.credentialKey === params.credentialKey &&
    active.providerKey === params.providerKey
  ) {
    return active.promise;
  }
  // SWR replies and invalidation must retain publication and finalization ownership.
  const promise = trackAsyncWork(() =>
    loadProviderUsageSummary({
      providers: params.providerIds,
      agentDir: params.agentDir,
      authStore: params.authStore,
      config: params.configRef,
      timeoutMs: PROVIDER_USAGE_TIMEOUT_MS,
      // Fork: ACP agents and other plugin usage sources share this snapshot.
      includeUsageSources: true,
    })
      .then((freshUsage) => {
        const usage = retainLastGoodOnTimeout(freshUsage, params.previous?.summary);
        if (isCurrent()) {
          agentEntries(usageCacheByAgentId, params.agentId).set(params.providerKey, {
            agentDir: params.agentDir,
            configRef: params.configRef,
            credentialKey: params.credentialKey,
            providerKey: params.providerKey,
            refreshedAt: Date.now(),
            summary: usage,
            usageByProvider: mapProviderUsage(usage, params.previous?.usageByProvider),
          });
        }
        return usage;
      })
      .catch((err: unknown) => {
        // Usage is auxiliary and stale data remains valid. A failed refresh
        // publishes nothing, so a capable client keeps seeing the incomplete
        // marker and reports it once its retry budget is spent.
        log.debug(
          `usage refresh failed: providers=${params.providerIds.join(",")} error=${formatForLog(err)}`,
        );
        throw err;
      })
      .finally(() => {
        if (isCurrent()) {
          usageRefreshByAgentId.get(params.agentId)?.delete(params.providerKey);
        }
      }),
  );
  const refresh: ProviderUsageRefresh = {
    agentDir: params.agentDir,
    configRef: params.configRef,
    credentialKey: params.credentialKey,
    providerKey: params.providerKey,
    promise,
  };
  agentEntries(usageRefreshByAgentId, params.agentId).set(params.providerKey, refresh);
  return promise;
}

type ProviderUsageCacheParams = {
  agentId: string;
  agentDir: string;
  authStore?: AuthProfileStore;
  configRef: OpenClawConfig;
  credentialKey: string;
  coldRead?: "refresh-marker";
  forceRefresh?: boolean;
  providerIds: UsageProviderId[];
  now: number;
};

function resolveUsageCacheTtlMs(config: OpenClawConfig, entry?: ProviderUsageCacheEntry): number {
  const ttl = config.models?.usage?.cacheTtlMs ?? DEFAULT_USAGE_CACHE_TTL_MS;
  return entry?.summary.providers.some((provider) => provider.refreshing)
    ? Math.min(ttl, REFRESHING_USAGE_CACHE_TTL_MS)
    : ttl;
}

function resolveProviderUsageCacheRead(params: ProviderUsageCacheParams) {
  const providerIds = params.providerIds.toSorted();
  const providerKey = providerIds.join("\0");
  const credentialKey = scopeProviderUsageCredentialKey(params.credentialKey, providerIds);
  const cached = usageCacheByAgentId.get(params.agentId)?.get(providerKey);
  const matching =
    cached?.agentDir === params.agentDir &&
    cached.configRef === params.configRef &&
    cached.credentialKey === credentialKey
      ? cached
      : undefined;
  const needsRefresh =
    params.forceRefresh === true ||
    !matching ||
    params.now - matching.refreshedAt >= resolveUsageCacheTtlMs(params.configRef, matching) ||
    // Fork: a provider answered "insufficient balance" after this snapshot was read.
    matching.summary.providers.some((provider) =>
      isProviderUsageInvalidatedSince(provider.provider, matching.refreshedAt),
    );
  return {
    matching,
    needsRefresh,
    refreshParams: {
      agentId: params.agentId,
      agentDir: params.agentDir,
      authStore: params.authStore,
      configRef: params.configRef,
      credentialKey,
      providerIds,
      providerKey,
      previous: matching,
    },
  };
}

/** Ordinary reads stay nonblocking; post-run reads await only cold or stale usage. */
export async function readProviderUsage(
  params: ProviderUsageCacheParams & { awaitRefresh?: boolean },
): Promise<{ usageByProvider: Map<string, ProviderUsageStatus>; refreshAt?: number }> {
  if (params.providerIds.length === 0) {
    usageCacheByAgentId.delete(params.agentId);
    return { usageByProvider: new Map() };
  }
  const { matching, needsRefresh, refreshParams } = resolveProviderUsageCacheRead(params);
  let published = matching;
  if (needsRefresh) {
    const refresh = scheduleProviderUsageRefresh(refreshParams);
    if (params.awaitRefresh) {
      const usage = await refresh;
      // Fork: an ACP agent's account (usage source) never fails a model provider refresh.
      const failed = usage.providers.find((provider) => provider.error && !provider.usageOnly);
      if (failed) {
        throw new Error(`Provider usage refresh failed for ${failed.provider}. Try again later.`);
      }
      // Logout or credential replacement can retire an in-flight publication.
      published = resolveProviderUsageCacheRead(params).matching;
    } else {
      void refresh.catch(() => {});
    }
  }
  return {
    usageByProvider: published?.usageByProvider ?? new Map(),
    refreshAt: published
      ? published.refreshedAt + resolveUsageCacheTtlMs(params.configRef, published)
      : params.now,
  };
}

/** Shares the models.authStatus cache contract with the unscoped usage.status RPC. */
export async function loadUsageStatusStaleWhileRevalidate(options: {
  config: OpenClawConfig;
  coldRead?: "refresh-marker";
}): Promise<UsageSummary> {
  const snapshot = await getProviderUsageRuntimeSnapshot({ config: options.config });
  const params: ProviderUsageCacheParams = {
    agentId: snapshot.agentId,
    agentDir: snapshot.agentDir,
    authStore: snapshot.store,
    configRef: snapshot.configRef,
    credentialKey: snapshot.credentialKey,
    providerIds: snapshot.providerIds,
    coldRead: options.coldRead,
    now: Date.now(),
  };
  if (params.providerIds.length === 0 && !hasPluginUsageSources()) {
    usageCacheByAgentId.delete(params.agentId);
    return { updatedAt: params.now, providers: [] };
  }
  const { matching, needsRefresh, refreshParams } = resolveProviderUsageCacheRead(params);
  if (matching && !needsRefresh) {
    return matching.summary;
  }
  const refresh = scheduleProviderUsageRefresh(refreshParams);
  if (matching) {
    void refresh.catch(() => {});
    // Fork: an invalidated provider shows as refreshing, not with its old balance.
    return maskInvalidatedProviderUsage(matching.summary, matching.refreshedAt);
  }
  if (params.coldRead !== "refresh-marker") {
    return await refresh;
  }
  void refresh.catch(() => {});
  return { updatedAt: params.now, providers: [], refreshing: true };
}
