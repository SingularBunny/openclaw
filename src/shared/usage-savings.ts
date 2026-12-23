import type {
  CostUsageTotals,
  SessionDailyModelUsage,
  SessionModelUsage,
} from "../infra/session-cost-usage.types.js";

export type UsageSavingsReference = { provider: string; model: string };

/**
 * Default counterfactual baseline for the savings estimate: the top-tier model the
 * work would otherwise have run on. Chosen up front, before any results are seen, and
 * surfaced on the dashboard as the stated assumption rather than hidden.
 */
export const DEFAULT_USAGE_SAVINGS_REFERENCE: UsageSavingsReference = {
  provider: "anthropic",
  model: "claude-opus-5-5",
};

export type UsageSavingsModelRow = {
  provider?: string;
  model?: string;
  tokens: number;
  actualCost: number;
  referenceCost: number;
  avoidedCost: number;
};

export type UsageSavingsDaily = { date: string; actualCost: number; avoidedCost: number };

export type UsageSavings = {
  reference: UsageSavingsReference;
  actualCost: number;
  referenceCost: number;
  /** Net monetary avoidance (referenceCost − actualCost); negative where a model is pricier than the reference. */
  avoidedCost: number;
  /** false when any non-reference model's counterfactual price could not be resolved. */
  pricingComplete: boolean;
  byModel: UsageSavingsModelRow[];
  daily: UsageSavingsDaily[];
};

function modelKey(provider?: string, model?: string): string {
  return `${provider ?? "unknown"}/${model ?? "unknown"}`;
}

/**
 * Counterfactual avoided cost from model tiering: reprice every model's tokens at a
 * single reference model and compare with the actual cost. Purely monetary — the
 * token volume is identical, only the per-token price differs — so this does NOT
 * represent token savings (token-level measures need separate instrumentation). The
 * baseline (reference model) is an assumption chosen up front, before any results are
 * seen, and surfaced to the reader rather than hidden.
 *
 * The reference is matched by MODEL alone: a model run under any provider (e.g. Opus
 * via `claude-cli` vs `anthropic`) is already the reference and claims zero avoidance.
 * Each cheaper model is repriced at the reference model under ITS OWN provider, so the
 * counterfactual price is the one the fleet would actually have paid.
 *
 * @param priceAtReference prices a token bucket at the reference model under the given
 *   provider; returns undefined when that reference pricing is unavailable, in which
 *   case the model claims no avoidance and `pricingComplete` becomes false.
 */
export function computeUsageSavings(
  byModel: readonly SessionModelUsage[],
  modelDaily: readonly SessionDailyModelUsage[],
  reference: UsageSavingsReference,
  priceAtReference: (provider: string | undefined, tokens: CostUsageTotals) => number | undefined,
): UsageSavings | undefined {
  if (byModel.length === 0) {
    return undefined;
  }

  const rows: UsageSavingsModelRow[] = [];
  const perModel = new Map<string, { avoided: number }>();
  let totalActual = 0;
  let totalReference = 0;
  let pricingComplete = true;

  for (const entry of byModel) {
    const actualCost = entry.totals.totalCost;
    const isReference = entry.model === reference.model;
    let referenceCost: number;
    if (isReference) {
      // Repricing the reference model at itself is a no-op; never invent self-avoidance.
      referenceCost = actualCost;
    } else {
      const priced = priceAtReference(entry.provider, entry.totals);
      if (priced === undefined) {
        pricingComplete = false;
        referenceCost = actualCost;
      } else {
        referenceCost = priced;
      }
    }
    const avoidedCost = referenceCost - actualCost;
    rows.push({
      provider: entry.provider,
      model: entry.model,
      tokens: entry.totals.totalTokens,
      actualCost,
      referenceCost,
      avoidedCost,
    });
    totalActual += actualCost;
    totalReference += referenceCost;
    perModel.set(modelKey(entry.provider, entry.model), { avoided: avoidedCost });
  }

  // Daily allocation: spread each model's avoided cost across days in proportion to
  // that model's daily cost (falling back to daily tokens when the model's cost is
  // zero). Per-category tokens are not retained per day, so an exact daily reprice is
  // impossible; proportional allocation keeps the daily series summing to the headline.
  const modelDailyDenom = new Map<string, { cost: number; tokens: number }>();
  for (const day of modelDaily) {
    const key = modelKey(day.provider, day.model);
    const acc = modelDailyDenom.get(key) ?? { cost: 0, tokens: 0 };
    acc.cost += day.cost;
    acc.tokens += day.tokens;
    modelDailyDenom.set(key, acc);
  }

  const dailyMap = new Map<string, UsageSavingsDaily>();
  for (const day of modelDaily) {
    const key = modelKey(day.provider, day.model);
    const entry = dailyMap.get(day.date) ?? { date: day.date, actualCost: 0, avoidedCost: 0 };
    entry.actualCost += day.cost;
    const model = perModel.get(key);
    if (model && model.avoided !== 0) {
      const denom = modelDailyDenom.get(key);
      let share = 0;
      if (denom && denom.cost > 0) {
        share = day.cost / denom.cost;
      } else if (denom && denom.tokens > 0) {
        share = day.tokens / denom.tokens;
      }
      entry.avoidedCost += model.avoided * share;
    }
    dailyMap.set(day.date, entry);
  }

  const sortedRows = rows.toSorted((a, b) => b.avoidedCost - a.avoidedCost);
  const daily = Array.from(dailyMap.values()).toSorted((a, b) => a.date.localeCompare(b.date));

  return {
    reference,
    actualCost: totalActual,
    referenceCost: totalReference,
    avoidedCost: totalReference - totalActual,
    pricingComplete,
    byModel: sortedRows,
    daily,
  };
}
