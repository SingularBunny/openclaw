import { type Accessor, createMemo, createSignal, onCleanup } from "solid-js";
import type { SidebarAttentionStore } from "../app/sidebar-attention-store.ts";
import { formatAutomationNextRun } from "../lib/cron/automation-next-run-format.ts";
import { automationSessionJobId } from "../lib/cron/automation-session.ts";
import { readVisibleTime } from "../lib/reactive/visible-clock.ts";

/**
 * Fork (N48): the compact countdown an automation chat row shows under its name ("in 2 h", "—" when
 * paused, nothing otherwise). Reuses the sidebar's already-loaded cron (attention store): only
 * automation rows subscribe to it, the minute clock keeps the countdown live, and the subscription
 * re-reads once cron finishes loading. The session key is fixed per row, so it is read once here.
 */
export function createAutomationNextRunLabel(
  attention: SidebarAttentionStore | undefined,
  sessionKey: string | null | undefined,
): Accessor<string | null> {
  if (!attention || automationSessionJobId(sessionKey) === null) {
    return () => null;
  }
  const [cronEpoch, setCronEpoch] = createSignal(0);
  onCleanup(attention.subscribe(() => setCronEpoch((epoch) => epoch + 1)));
  return createMemo(() => {
    cronEpoch();
    return formatAutomationNextRun(
      attention.automationNextRun(sessionKey, readVisibleTime(60_000)),
      "sidebar",
    );
  });
}
