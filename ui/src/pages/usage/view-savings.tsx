import { createMemo, For, Show } from "solid-js";
import type { UsageSavings } from "../../../../src/shared/usage-savings.js";
import { t } from "../../lib/reactive/i18n.ts";
import "../../components/tooltip.ts";
import { formatAnalysisCost, formatFullDate } from "./metrics.ts";

// Reference ids are stable; a tiny prettifier keeps the headline readable without a catalog.
function prettyModel(model: string): string {
  return model === "claude-opus-5-5" ? "Opus 5.5" : model;
}

function modelLabel(provider?: string, model?: string): string {
  const name = model ?? t("usage.daily.other");
  return provider ? `${provider} · ${name}` : name;
}

// Distinct hues for the per-model breakdown; falls back to the accent for overflow.
const MODEL_COLORS = ["var(--ok)", "var(--accent)", "var(--info)", "var(--warn)", "var(--oc-border-strong)"];

export function UsageSavingsSection(props: { savings: UsageSavings }) {
  const referenceModel = () => prettyModel(props.savings.reference.model);

  // We actually pay this share of the all-on-reference baseline (unit-economics lens).
  const baselineShare = createMemo(() => {
    const reference = props.savings.referenceCost;
    return reference > 0 ? props.savings.actualCost / reference : 1;
  });

  // Only positive contributions make up the breakdown bar; negatives (models pricier
  // than the reference) stay visible in the legend with their sign.
  const positives = createMemo(() =>
    props.savings.byModel.filter((row) => row.avoidedCost > 0),
  );
  const positiveTotal = createMemo(() =>
    positives().reduce((sum, row) => sum + row.avoidedCost, 0),
  );

  // Running sum across days so the sparkline reads as cumulative growth.
  const cumulative = createMemo(() => {
    let running = 0;
    return props.savings.daily.map((day) => {
      running += day.avoidedCost;
      return { date: day.date, value: running };
    });
  });
  const cumulativeMax = createMemo(() =>
    Math.max(0, ...cumulative().map((point) => point.value)),
  );

  return (
    <div class="settings-group usage-panel usage-left-card usage-savings-section">
      <div class="card-title">
        {t("usage.savings.title")}
        <div class="card-sub">{t("usage.savings.subtitle", { model: referenceModel() })}</div>
      </div>

      <div class="usage-savings-headline">
        <div class="usage-savings-figure">
          <span
            class={[
              "usage-savings-amount",
              { "usage-savings-amount--negative": props.savings.avoidedCost < 0 },
            ]}
          >
            {formatAnalysisCost(props.savings.avoidedCost)}
          </span>
          <span class="usage-savings-caption">{t("usage.savings.fromModelTiering")}</span>
        </div>
        <div class="usage-savings-figure usage-savings-figure--muted">
          <span class="usage-savings-amount usage-savings-amount--sub">
            {`${(baselineShare() * 100).toFixed(0)}%`}
          </span>
          <span class="usage-savings-caption">
            {t("usage.savings.shareOfBaseline", { model: referenceModel() })}
          </span>
        </div>
      </div>

      <div class="usage-savings-compare">
        {t("usage.savings.actualVsReference", {
          actual: formatAnalysisCost(props.savings.actualCost),
          model: referenceModel(),
          reference: formatAnalysisCost(props.savings.referenceCost),
        })}
      </div>

      <Show when={cumulative().length > 0 && cumulativeMax() > 0}>
        <div class="usage-savings-spark-wrap">
          <div class="card-sub">{t("usage.savings.cumulative")}</div>
          <div class="usage-savings-spark">
            <For each={cumulative()}>
              {(point) => (
                <span
                  class="usage-savings-spark-bar"
                  style={{ height: `${((point.value / cumulativeMax()) * 100).toFixed(2)}%` }}
                  title={`${formatFullDate(point.date)}: ${formatAnalysisCost(point.value)}`}
                />
              )}
            </For>
          </div>
        </div>
      </Show>

      <Show when={positives().length > 0 && positiveTotal() > 0}>
        <div class="usage-savings-breakdown">
          <div class="card-sub">{t("usage.savings.byModel")}</div>
          <div class="cost-breakdown-bar">
            <For each={positives()}>
              {(row, index) => (
                <div
                  class="cost-segment"
                  style={{
                    width: `${((row.avoidedCost / positiveTotal()) * 100).toFixed(1)}%`,
                    background: MODEL_COLORS[index() % MODEL_COLORS.length],
                  }}
                  title={`${modelLabel(row.provider, row.model)}: ${formatAnalysisCost(row.avoidedCost)}`}
                />
              )}
            </For>
          </div>
          <ul class="usage-savings-legend">
            <For each={props.savings.byModel.filter((row) => row.avoidedCost !== 0)}>
              {(row, index) => (
                <li>
                  <span
                    class="legend-dot"
                    style={{
                      background:
                        row.avoidedCost > 0
                          ? MODEL_COLORS[index() % MODEL_COLORS.length]
                          : "var(--danger)",
                    }}
                  />
                  {modelLabel(row.provider, row.model)}
                  <b>{formatAnalysisCost(row.avoidedCost)}</b>
                </li>
              )}
            </For>
          </ul>
        </div>
      </Show>

      <Show when={!props.savings.pricingComplete}>
        <div class="usage-savings-note usage-savings-note--warn">{t("usage.savings.incomplete")}</div>
      </Show>
      <div class="usage-savings-note">{t("usage.savings.note")}</div>
    </div>
  );
}
