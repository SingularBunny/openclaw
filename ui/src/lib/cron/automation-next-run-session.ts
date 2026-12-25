import { automationSessionJobId } from "./automation-session.ts";
import {
  resolveAutomationNextRun,
  type AutomationNextRun,
  type AutomationNextRunJob,
} from "./automation-next-run.ts";

/**
 * Resolve an automation chat's next-run state from a list of already-loaded cron jobs (N48). The
 * sidebar reads the attention store's compact jobs; the chat header reads the session inventory —
 * both call this with whatever jobs they hold, keyed by the job id embedded in the session key.
 * Case-insensitive id match mirrors the automations hovercard.
 */
export function resolveSessionAutomationNextRun(
  jobs: ReadonlyArray<AutomationNextRunJob & { id: string }>,
  sessionKey: string | null | undefined,
  nowMs: number,
): AutomationNextRun {
  const jobId = automationSessionJobId(sessionKey)?.toLowerCase();
  if (!jobId) {
    return { kind: "none" };
  }
  const job = jobs.find((candidate) => candidate.id.toLowerCase() === jobId);
  return resolveAutomationNextRun(job, nowMs);
}
