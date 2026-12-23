import {
  createGatewayActiveWorkSnapshot,
  type GatewayActiveWorkInspectors,
  type GatewayActiveWorkSnapshot,
} from "../infra/gateway-active-work.js";
import { countRunningAgentTurns } from "./restart-agent-run-wait.js";

/**
 * Active-work counts exposed on the authenticated `/readyz` probe so a pre-restart /
 * pre-build check can tell whether a stop would drain (graceful) or return at once.
 * This is the trustworthy signal that journal-grep heuristics miss: long turns past
 * their early milestones, and pending reply delivery, still count here.
 */
export type GatewayActiveWorkProbe = {
  /** No active work of any kind; a stop drains in moments. */
  idle: boolean;
  totalActive: number;
  /** Max of the overlapping agent-turn registries — what a graceful drain waits on. */
  runningAgentTurns: number;
  queuedTurns: number;
  pendingReplies: number;
  cronRuns: number;
  mediaRuns: number;
};

export function summarizeGatewayActiveWorkProbe(
  snapshot: GatewayActiveWorkSnapshot,
): GatewayActiveWorkProbe {
  const counts = snapshot.counts;
  return {
    idle: snapshot.idle,
    totalActive: counts.totalActive,
    runningAgentTurns: countRunningAgentTurns(counts),
    queuedTurns: counts.queuedTurns,
    pendingReplies: counts.pendingReplies,
    cronRuns: counts.cronRuns,
    mediaRuns: counts.mediaRuns,
  };
}

let activeWorkProbeSource: (() => GatewayActiveWorkProbe) | undefined;

/** Registered once the runtime can inspect active work; the probe then reads it live. */
export function registerGatewayActiveWorkProbe(
  inspectors: Partial<GatewayActiveWorkInspectors>,
): void {
  activeWorkProbeSource = () =>
    summarizeGatewayActiveWorkProbe(createGatewayActiveWorkSnapshot(inspectors));
}

export function clearGatewayActiveWorkProbe(): void {
  activeWorkProbeSource = undefined;
}

/** Live active-work counts, or undefined before the runtime has registered its source. */
export function readGatewayActiveWorkProbe(): GatewayActiveWorkProbe | undefined {
  return activeWorkProbeSource?.();
}
