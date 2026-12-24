import type { SessionRunStatus } from "../../../packages/gateway-protocol/src/schema/sessions-row.js";
import { isSessionRunStateActive } from "../../../src/shared/session-run-state.js";

export { isSessionRunStateActive };

/** Chat-only presentation: settlement still owns an active, abortable run. */
export function isSessionRunVisuallyActive(active: boolean, phase?: string): boolean {
  return active && phase !== "finishing" && phase !== "answer";
}

/**
 * Fork (N60): a chat that launched background agents stays visually active (sidebar/header spinner on)
 * while any child run is live, even after its own turn yields to await them or ends. Its own run reads
 * inactive once yielded, so without this the spinner goes dark and you cannot tell which chats are working.
 */
export function isSessionRowVisuallyActive(state: {
  hasActiveRun?: boolean;
  status?: SessionRunStatus;
  hasActiveSubagentRun?: boolean;
}): boolean {
  return isSessionRunStateActive(state) || state.hasActiveSubagentRun === true;
}
