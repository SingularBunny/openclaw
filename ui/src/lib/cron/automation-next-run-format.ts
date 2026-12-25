import { formatDateTimeMs, formatRelativeTimestamp } from "../format.ts";
import type { AutomationNextRun } from "./automation-next-run.ts";

/** Injectable sub-formatters so the composition is unit-testable without the i18n/locale runtime. */
export type AutomationNextRunFormatters = {
  relative: (ms: number) => string;
  absolute: (ms: number) => string;
};

const defaultFormatters: AutomationNextRunFormatters = {
  relative: (ms) => formatRelativeTimestamp(ms),
  absolute: (ms) => formatDateTimeMs(ms),
};

/**
 * Compose an automation chat's next-run state into a display string (N48, increment 2 logic).
 * Sidebar shows the compact countdown; the chat header shows the absolute time plus the countdown.
 * Paused/disabled automations render a dash; a running or non-scheduled chat shows nothing here.
 * The exact absolute wording (e.g. "tomorrow 04:00") and countdown precision are refined against the
 * live UI in the wiring step; this layer only owns the state branching and sidebar/header shape.
 */
export function formatAutomationNextRun(
  run: AutomationNextRun,
  variant: "sidebar" | "header",
  formatters: AutomationNextRunFormatters = defaultFormatters,
): string | null {
  if (run.kind === "paused") {
    return "—";
  }
  if (run.kind !== "scheduled") {
    return null;
  }
  const relative = formatters.relative(run.nextRunAtMs);
  if (variant === "sidebar") {
    return relative;
  }
  return `${formatters.absolute(run.nextRunAtMs)} · ${relative}`;
}
