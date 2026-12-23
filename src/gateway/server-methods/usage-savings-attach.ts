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
  const referencePricing = resolveModelCostConfig({
    provider: DEFAULT_USAGE_SAVINGS_REFERENCE.provider,
    model: DEFAULT_USAGE_SAVINGS_REFERENCE.model,
    config,
  });
  const savings = computeUsageSavings(
    aggregates.byModel,
    aggregates.modelDaily ?? [],
    DEFAULT_USAGE_SAVINGS_REFERENCE,
    referencePricing ? (tokens) => calculateUsageCost(tokens, referencePricing).total : () => undefined,
  );
  if (savings) {
    aggregates.savings = savings;
  }
}
