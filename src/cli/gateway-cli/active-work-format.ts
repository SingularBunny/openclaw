import { colorize, theme } from "../../../packages/terminal-core/src/theme.js";
import type { GatewayMaintenanceStatus } from "../../gateway/server-methods/maintenance-mode.js";

export type GatewayActiveWorkView = Pick<
  GatewayMaintenanceStatus,
  "activeWork" | "activeTurns" | "blockers"
> & { active?: boolean };

/** True when active work exceeds the gate limit — a non-zero pre-restart signal. */
export function activeWorkExceedsLimit(activeWork: number, max: number): boolean {
  return activeWork > Math.max(0, max);
}

/** Human-readable lines for `openclaw gateway active-work`. */
export function renderGatewayActiveWork(status: GatewayActiveWorkView, rich: boolean): string[] {
  const idle = status.activeWork <= 0;
  const lines = [
    colorize(rich, theme.heading, "Gateway Active Work"),
    idle
      ? colorize(rich, theme.success, "idle — a stop would drain in moments")
      : `${colorize(rich, theme.muted, "active work:")} ${status.activeWork} ${colorize(
          rich,
          theme.muted,
          `(running turns: ${status.activeTurns})`,
        )}`,
  ];
  if (status.active) {
    lines.push(colorize(rich, theme.muted, "maintenance mode is ON"));
  }
  for (const blocker of status.blockers) {
    lines.push(`  - ${blocker}`);
  }
  return lines;
}
