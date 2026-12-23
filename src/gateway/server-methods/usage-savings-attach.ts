import { calculateUsageCost } from "@openclaw/llm-core";
import {
  computeUsageSavings,
  DEFAULT_USAGE_SAVINGS_REFERENCE,
} from "../../shared/usage-savings.js";
import type { SessionsUsageAggregates } from "../../shared/usage-types.js";
import { resolveModelCostConfig } from "../../utils/usage-format.js";

/**
 * Attaches the counterfactual savings estimate to the aggregates in place by repricing
 * every model's tokens at the reference model. Pricing lives on the Gateway, so this
 * runs here (not in the shared overview owner) and is called on the final slice so all
 * production paths — worker report, inline report, and the direct overview — carry it.
 */
export function attachUsageSavings(
  aggregates: SessionsUsageAggregates,
  config: Parameters<typeof resolveModelCostConfig>[0]["config"],
): void {
  if (aggregates.byModel.length === 0) {
    return;
  }
  // Reprice a cheaper model at the reference model under that model's OWN provider, so
  // the counterfactual is the price the fleet would actually have paid (e.g. a haiku
  // turn on claude-cli is compared with Opus on claude-cli, not on anthropic). Resolved
  // pricing is memoized per provider.
  const pricingByProvider = new Map<string, ReturnType<typeof resolveModelCostConfig>>();
  const referencePricingFor = (provider: string | undefined) => {
    const key = provider ?? "";
    if (!pricingByProvider.has(key)) {
      pricingByProvider.set(
        key,
        resolveModelCostConfig({ provider, model: DEFAULT_USAGE_SAVINGS_REFERENCE.model, config }),
      );
    }
    return pricingByProvider.get(key);
  };
  const savings = computeUsageSavings(
    aggregates.byModel,
    aggregates.modelDaily ?? [],
    DEFAULT_USAGE_SAVINGS_REFERENCE,
    (provider, tokens) => {
      const pricing = referencePricingFor(provider);
      return pricing ? calculateUsageCost(tokens, pricing).total : undefined;
    },
  );
  if (savings) {
    aggregates.savings = savings;
  }
}
