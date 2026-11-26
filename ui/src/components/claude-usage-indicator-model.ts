import { formatBillingAmount } from "../../../src/infra/provider-usage.format.js";
// Fork: pure view model for the always-visible subscription usage indicator (Claude first, then
// any other provider whose usage the Gateway reports with limit windows or a balance).
import type {
  ProviderUsageRateLimit,
  ProviderUsageSnapshot,
  UsageProviderId,
  UsageSummary,
  UsageWindow,
} from "../../../src/infra/provider-usage.types.js";
import { registerClaudeUsageEnglish } from "../i18n/locales/en-claude-usage.ts";

registerClaudeUsageEnglish();

type Translate = (key: string, params?: Record<string, string>) => string;

export type ClaudeUsageTone = "ok" | "warn" | "danger";

export type ClaudeUsageRow = {
  key: string;
  label: string;
  percent: number;
  resetAt?: number;
  tone: ClaudeUsageTone;
};

/** A balance-only provider (an ACP agent's credits, a prepaid API key): one line, no bar. */
export type ClaudeUsageBalance = {
  label: string;
  amount: string;
  tone: ClaudeUsageTone;
};

export type ClaudeUsageView = {
  rows: ClaudeUsageRow[];
  /** Shown when the provider reports no windows, or next to them when nothing is left. */
  balance?: ClaudeUsageBalance;
  plan?: string;
  /** Present only for a warning or a reached limit from the latest turn. */
  rateLimit?: ProviderUsageRateLimit & { label?: string };
  /** When the shown windows were last read; set only while the latest read had none. */
  staleSince?: number;
};

/** The last read that carried Claude windows, kept across failed or windowless reads. */
export type ClaudeUsageLastGood = { snapshot: ProviderUsageSnapshot; at: number };

/** One sidebar block: a provider's usage view with the name to title it by. */
export type ProviderUsageView = ClaudeUsageView & {
  provider: UsageProviderId;
  displayName: string;
};

/** The last read with windows, per provider. */
export type ProviderUsageLastGood = Partial<Record<UsageProviderId, ClaudeUsageLastGood>>;

/** How long the last good windows stay on screen while reads keep failing. */
export const CLAUDE_USAGE_STALE_KEEP_MS = 6 * 60 * 60 * 1000;

function providerSnapshot(summary: UsageSummary | null | undefined, provider: UsageProviderId) {
  return summary?.providers.find((entry) => entry.provider === provider);
}

function claudeSnapshot(summary: UsageSummary | null | undefined) {
  return providerSnapshot(summary, "anthropic");
}

function hasWindows(
  snapshot: ProviderUsageSnapshot | undefined,
): snapshot is ProviderUsageSnapshot {
  return snapshot !== undefined && !snapshot.error && snapshot.windows.length > 0;
}

function balanceOf(snapshot: ProviderUsageSnapshot | undefined) {
  if (!snapshot || snapshot.error) {
    return undefined;
  }
  const entry = snapshot.billing?.find((billing) => billing.type === "balance");
  return entry?.type === "balance" && Number.isFinite(entry.amount) ? entry : undefined;
}

/** A read worth showing and remembering: limit windows, or a balance without them. */
function hasUsage(snapshot: ProviderUsageSnapshot | undefined): snapshot is ProviderUsageSnapshot {
  return hasWindows(snapshot) || balanceOf(snapshot) !== undefined;
}

/** Remembers a read with Claude windows; any other read keeps the previous one. */
export function rememberClaudeUsage(
  previous: ClaudeUsageLastGood | null,
  summary: UsageSummary | null | undefined,
  now: number,
): ClaudeUsageLastGood | null {
  const snapshot = claudeSnapshot(summary);
  return hasWindows(snapshot) ? { snapshot, at: now } : previous;
}

/**
 * Per provider, remembers a read with windows or a balance; any other read keeps that provider's
 * previous one.
 */
export function rememberProviderUsage(
  previous: ProviderUsageLastGood,
  summary: UsageSummary | null | undefined,
  now: number,
): ProviderUsageLastGood {
  const next: ProviderUsageLastGood = { ...previous };
  for (const snapshot of summary?.providers ?? []) {
    if (hasUsage(snapshot)) {
      next[snapshot.provider] = { snapshot, at: now };
    }
  }
  return next;
}

const WARN_PERCENT = 70;
const DANGER_PERCENT = 90;

/** Claude CLI `rateLimitType` ids mapped to the usage window labels the Gateway reports. */
const RATE_LIMIT_WINDOW_LABELS: Record<string, string> = {
  five_hour: "5h",
  seven_day: "Week",
  seven_day_opus: "Opus",
  seven_day_sonnet: "Sonnet",
};

function toneFor(percent: number): ClaudeUsageTone {
  return percent >= DANGER_PERCENT ? "danger" : percent >= WARN_PERCENT ? "warn" : "ok";
}

function windowLabel(window: UsageWindow, t: Translate): string {
  switch (window.label) {
    case "5h":
      return t("common.claudeUsage.fiveHour");
    case "Week":
      return t("common.claudeUsage.week");
    case "Extra usage":
      return t("common.claudeUsage.extra");
    default:
      return window.label;
  }
}

function rateLimitLabel(limitType: string | undefined, t: Translate): string | undefined {
  if (!limitType) {
    return undefined;
  }
  const windowId = RATE_LIMIT_WINDOW_LABELS[limitType];
  if (windowId) {
    return windowLabel({ label: windowId, usedPercent: 0 }, t);
  }
  return limitType === "overage" ? t("common.claudeUsage.extra") : limitType;
}

/**
 * Selects Claude (Anthropic) subscription usage from a usage.status summary. Returns null
 * when there is nothing to show: no Claude snapshot, an error without windows, or only an
 * "allowed" turn status without windows.
 */
export function resolveClaudeUsageView(
  summary: UsageSummary | null | undefined,
  now: number,
  t: Translate,
  lastGood?: ClaudeUsageLastGood | null,
): ClaudeUsageView | null {
  return resolveSnapshotView(claudeSnapshot(summary), now, t, lastGood);
}

/**
 * Sidebar blocks for every provider with usage windows or a balance: Claude first, the rest in
 * the Gateway's order. Providers with neither (no login, an error) are left out.
 */
export function resolveProviderUsageViews(
  summary: UsageSummary | null | undefined,
  now: number,
  t: Translate,
  lastGood: ProviderUsageLastGood = {},
): ProviderUsageView[] {
  const providers: UsageProviderId[] = [];
  for (const id of [
    ...(summary?.providers ?? []).map((entry) => entry.provider),
    ...(Object.keys(lastGood) as UsageProviderId[]),
  ]) {
    if (!providers.includes(id)) {
      providers.push(id);
    }
  }
  providers.sort((a, b) => Number(b === "anthropic") - Number(a === "anthropic"));
  const views: ProviderUsageView[] = [];
  for (const provider of providers) {
    const latest = providerSnapshot(summary, provider);
    const remembered = lastGood[provider];
    const view = resolveSnapshotView(latest, now, t, remembered);
    if (view) {
      const displayName = latest?.displayName ?? remembered?.snapshot.displayName ?? provider;
      views.push({ ...view, provider, displayName });
    }
  }
  return views;
}

function resolveSnapshotView(
  latest: ProviderUsageSnapshot | undefined,
  now: number,
  t: Translate,
  lastGood?: ClaudeUsageLastGood | null,
): ClaudeUsageView | null {
  // An expired Claude CLI token, a timeout or a 5xx drop the windows for a while; the last
  // good ones stay, marked with their age, instead of the block vanishing.
  const stale =
    (!latest || (latest.windows.length === 0 && !balanceOf(latest))) &&
    lastGood !== undefined &&
    lastGood !== null &&
    now - lastGood.at < CLAUDE_USAGE_STALE_KEEP_MS
      ? lastGood
      : undefined;
  const snapshot = stale
    ? { ...stale.snapshot, rateLimit: latest?.rateLimit ?? stale.snapshot.rateLimit }
    : latest;
  if (!snapshot) {
    return null;
  }
  const live =
    snapshot.rateLimit &&
    snapshot.rateLimit.status !== "allowed" &&
    (snapshot.rateLimit.resetAt === undefined || snapshot.rateLimit.resetAt > now)
      ? snapshot.rateLimit
      : undefined;
  const rejectedWindow = live?.status === "rejected" ? live.limitType : undefined;
  const rejectedLabel = rejectedWindow ? RATE_LIMIT_WINDOW_LABELS[rejectedWindow] : undefined;
  const rows = snapshot.windows.map((window, index): ClaudeUsageRow => {
    // A turn rejected on this window is newer than the minute-cached percentage.
    const rejected = rejectedLabel !== undefined && window.label === rejectedLabel;
    const percent = rejected ? 100 : Math.round(Math.min(100, Math.max(0, window.usedPercent)));
    const resetAt = rejected && live?.resetAt !== undefined ? live.resetAt : window.resetAt;
    return {
      key: `${index}:${window.label}`,
      label: windowLabel(window, t),
      percent,
      ...(resetAt !== undefined && resetAt > now ? { resetAt } : {}),
      tone: toneFor(percent),
    };
  });
  // A provider with windows keeps its compact bars; a balance is shown where there are none, and
  // also next to the bars once it is spent (an OpenRouter key under budget on an empty account).
  const balance = balanceOf(snapshot);
  const billing = rows.length === 0 || (balance && balance.amount <= 0) ? balance : undefined;
  if (rows.length === 0 && !live && !billing) {
    return null;
  }
  const label = rateLimitLabel(live?.limitType, t);
  return {
    rows,
    ...(billing
      ? {
          balance: {
            label: billing.label ?? t("common.claudeUsage.balance"),
            amount: formatBillingAmount(billing.amount, billing.unit),
            // Nothing left to spend: the provider refuses requests.
            tone: billing.amount <= 0 ? ("danger" as const) : ("ok" as const),
          },
        }
      : {}),
    ...(snapshot.plan ? { plan: snapshot.plan } : {}),
    ...(live ? { rateLimit: { ...live, ...(label ? { label } : {}) } } : {}),
    ...(stale ? { staleSince: stale.at } : {}),
  };
}

/** Compact countdown such as "2h 15m", "3d 4h" or "<1m". */
export function formatClaudeUsageCountdown(resetAt: number, now: number): string {
  const minutes = Math.max(0, Math.floor((resetAt - now) / 60_000));
  if (minutes < 1) {
    return "<1m";
  }
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0) {
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }
  if (hours > 0) {
    return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  }
  return `${mins}m`;
}
