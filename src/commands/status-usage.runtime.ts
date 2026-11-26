// Optional status usage probes own credential and provider runtime imports.
import {
  resolveAmbientOwnerAgentId,
  resolveConfiguredAgentId,
} from "../agents/agent-scope-config.js";
import { resolveAgentDir } from "../agents/agent-scope.js";
import { resolveAgentHarnessPolicy } from "../agents/harness/policy.js";
import { resolveModelAuthLabelAsync } from "../agents/model-auth-label.js";
import { resolveDefaultModelForAgent } from "../agents/model-selection.js";
import type { OpenClawConfig } from "../config/types.js";
import type { UsageSummary } from "../infra/provider-usage.types.js";
import { normalizeAgentId } from "../routing/session-key.js";
import {
  buildCodexSyntheticUsageAuth,
  mergeUsageSummaries,
  shouldUseCodexSyntheticUsageForRuntime,
  resolveUsageCredentialType,
} from "../status/codex-synthetic-usage.js";
import { resolveStatusGatewayProbeTimeoutMs } from "./status.gateway-probe-budget.js";

export type StatusUsageSummaryOptions = {
  config: OpenClawConfig;
  timeoutMs?: number;
  gatewayProbeDeadlineMs: number;
  agentId?: string;
  agentDir?: string;
  /**
   * Fork: when the Gateway answers, its `usage.status` (what the Control UI sidebar shows) adds the
   * providers this process cannot read itself: plugin usage sources such as ACP agents (Junie).
   */
  gatewayReachable?: boolean;
  fetchGatewayUsage?: (params: StatusUsageSummaryOptions) => Promise<UsageSummary | undefined>;
};

/** Fork: the Gateway's usage summary, or undefined when it does not answer in the probe budget. */
async function fetchGatewayUsageStatus(
  params: StatusUsageSummaryOptions,
): Promise<UsageSummary | undefined> {
  const timeoutMs = resolveStatusGatewayProbeTimeoutMs(params);
  if (timeoutMs === 0) {
    return undefined;
  }
  const { callGateway } = await import("../gateway/call.js");
  return await callGateway<UsageSummary>({
    method: "usage.status",
    params: {},
    timeoutMs,
    config: params.config,
  }).catch(() => undefined);
}

/**
 * Fork: adds the Gateway's providers this process did not read (vendor-neutral: any provider or
 * usage source the sidebar shows); a provider read here keeps its own entry.
 */
export function addGatewayOnlyUsageProviders(
  local: UsageSummary,
  gateway: UsageSummary | undefined,
): UsageSummary {
  if (!gateway || !Array.isArray(gateway.providers)) {
    return local;
  }
  const known = new Set(local.providers.map((provider) => provider.provider));
  const added = gateway.providers.filter(
    (provider) =>
      provider && typeof provider.provider === "string" && !known.has(provider.provider),
  );
  return added.length > 0 ? { ...local, providers: [...local.providers, ...added] } : local;
}

/** Loads provider usage for status output from an explicit or ambient system-agent scope. */
export async function resolveStatusUsageSummary(
  params: StatusUsageSummaryOptions,
): Promise<UsageSummary> {
  const gatewayUsage = params.gatewayReachable
    ? (params.fetchGatewayUsage ?? fetchGatewayUsageStatus)(params).catch(() => undefined)
    : Promise.resolve(undefined);
  return addGatewayOnlyUsageProviders(
    await resolveLocalStatusUsageSummary(params),
    await gatewayUsage,
  );
}

async function resolveLocalStatusUsageSummary(params: StatusUsageSummaryOptions) {
  const { loadProviderUsageSummary } = await import("../infra/provider-usage.js");
  const rawAgentId = params.agentId?.trim();
  if (params.agentId !== undefined && !rawAgentId) {
    throw new Error("--agent must not be blank");
  }
  const agentId = rawAgentId ? normalizeAgentId(rawAgentId) : undefined;
  if (agentId) {
    resolveConfiguredAgentId(params.config, agentId);
  }
  let resolvedAgentId = agentId;
  let agentDir = params.agentDir;
  if (!agentDir) {
    resolvedAgentId ??= resolveAmbientOwnerAgentId(params.config, undefined, {
      surface: "status usage credentials",
      hint: "Set agents.defaults.systemAgent.agentId.",
    });
    agentDir = resolveAgentDir(params.config, resolvedAgentId);
  }
  const usage = await loadProviderUsageSummary({
    timeoutMs: resolveStatusGatewayProbeTimeoutMs(params),
    config: params.config,
    agentDir,
  });
  const config = params.config;
  const configuredDefault = resolveDefaultModelForAgent({
    cfg: config,
    agentId: resolvedAgentId,
    allowPluginNormalization: false,
  });
  const policy = resolveAgentHarnessPolicy({
    config,
    agentId: resolvedAgentId,
    provider: configuredDefault.provider,
    modelId: configuredDefault.model,
  });
  if (
    !shouldUseCodexSyntheticUsageForRuntime({
      provider: configuredDefault.provider,
      effectiveHarness: policy.runtime,
    })
  ) {
    return usage;
  }
  const authLabel = await resolveModelAuthLabelAsync({
    provider: configuredDefault.provider,
    cfg: config,
    agentDir,
    includeExternalProfiles: false,
  });
  if (resolveUsageCredentialType(authLabel) === "api_key") {
    return usage;
  }
  const codexUsage = await loadProviderUsageSummary({
    timeoutMs: resolveStatusGatewayProbeTimeoutMs(params),
    providers: ["openai"],
    auth: [buildCodexSyntheticUsageAuth()],
    config: params.config,
    agentDir,
  });
  return mergeUsageSummaries(usage, codexUsage);
}
