import { createMemo, For, Show } from "solid-js";
import type { SessionsUsageAggregates } from "../../../../src/shared/usage-types.js";
import { t } from "../../lib/reactive/i18n.ts";
import "../../components/tooltip.ts";
import { formatAnalysisCost, formatFullDate, formatUsageTokens } from "./metrics.ts";

type DailyEntry = SessionsUsageAggregates["daily"][number];

/**
 * Unit-economics view — the FinOps-preferred lens (cost per unit of value) over the
 * raw savings number. Computed entirely from the aggregates already on the client:
 * effective price per million tokens and cost per session, plus a daily trend of the
 * blended price-per-token that falls as cheaper models and token-saving measures take
 * hold. No counterfactual, no new instrumentation.
 */
export function UsageUnitEconomics(props: {
  daily: DailyEntry[];
  totalCost: number;
  totalTokens: number;
  sessionCount: number;
}) {
  const pricePerMTok = createMemo(() =>
    props.totalTokens > 0 ? (props.totalCost / props.totalTokens) * 1_000_000 : 0,
  );
  const costPerSession = createMemo(() =>
    props.sessionCount > 0 ? props.totalCost / props.sessionCount : 0,
  );

  // Daily blended price per 1M tokens; the trend is the efficiency signal.
  const series = createMemo(() =>
    props.daily
      .filter((day) => day.tokens > 0)
      .map((day) => ({
        date: day.date,
        value: (day.cost / day.tokens) * 1_000_000,
      })),
  );
  const seriesMax = createMemo(() => Math.max(0, ...series().map((point) => point.value)));

  return (
    <Show when={props.totalTokens > 0}>
    <div class="settings-group usage-panel usage-left-card usage-unit-economics">
      <div class="card-title">
        {t("usage.unitEconomics.title")}
        <div class="card-sub">{t("usage.unitEconomics.subtitle")}</div>
      </div>

      <div class="usage-unit-figures">
        <div class="usage-unit-figure">
          <span class="usage-unit-amount">{formatAnalysisCost(costPerSession())}</span>
          <span class="usage-unit-caption">{t("usage.unitEconomics.perSession")}</span>
        </div>
        <div class="usage-unit-figure">
          <span class="usage-unit-amount">{formatAnalysisCost(pricePerMTok())}</span>
          <span class="usage-unit-caption">{t("usage.unitEconomics.perMTok")}</span>
        </div>
      </div>

      <Show when={series().length > 1 && seriesMax() > 0}>
        <div class="usage-unit-spark-wrap">
          <div class="card-sub">{t("usage.unitEconomics.trend")}</div>
          <div class="usage-unit-spark">
            <For each={series()}>
              {(point) => (
                <span
                  class="usage-unit-spark-bar"
                  style={{ height: `${((point.value / seriesMax()) * 100).toFixed(2)}%` }}
                  title={`${formatFullDate(point.date)}: ${formatAnalysisCost(point.value)} / 1M`}
                />
              )}
            </For>
          </div>
        </div>
      </Show>

      <div class="usage-unit-note">
        {t("usage.unitEconomics.note", { tokens: formatUsageTokens(props.totalTokens) })}
      </div>
    </div>
    </Show>
  );
}
