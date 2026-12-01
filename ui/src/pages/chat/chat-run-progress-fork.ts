// Fork (F114): what the running turn does right now, for the working line of any model:
// the current call, how many calls run at once, how many agents hold work, the plan step.
import type { ProgressCard } from "../../../../packages/gateway-protocol/src/index.ts";
import { t } from "../../i18n/index.ts";
import { resolveToolDisplay } from "../../lib/chat/tool-display.ts";
import type { ToolStreamEntry, ToolStreamHost } from "./tool-stream-contract.ts";

export type ChatRunProgress = {
  /** The newest call that has no result yet. */
  step?: string;
  /** Calls without a result; the ones an agent makes count as that agent's. */
  parallel: number;
  /** Agents among them. */
  agents: number;
  plan?: { index: number; total: number; step: string };
};

type ProgressHost = Pick<ToolStreamHost, "chatRunId" | "toolStreamById" | "toolStreamOrder">;

const AGENT_TOOLS = new Set(["agent", "task", "sessions_spawn"]);
const MAX_STEP_CHARS = 120;

function isRunning(entry: ToolStreamEntry): boolean {
  if (entry.resultReceived) {
    return false;
  }
  const item = entry.activity?.at(-1);
  return !item || (item.phase !== "end" && (!item.status || item.status === "running"));
}

const isAgent = (entry: ToolStreamEntry) => AGENT_TOOLS.has(entry.name.trim().toLowerCase());

function stepTitle(entry: ToolStreamEntry): string {
  const args = entry.args as Record<string, unknown> | undefined;
  const agentName = isAgent(entry) ? (args?.label ?? args?.description) : undefined;
  const item = entry.activity?.at(-1);
  let title = typeof agentName === "string" ? agentName : "";
  if (!title.trim()) {
    const display = resolveToolDisplay({ name: entry.name, args: entry.args });
    // A recorded detail alone ("from /tmp/a.jpg") does not say what is done with it.
    const detail = item?.meta?.replace(/^from /u, "") ?? display.detail;
    title = detail ? `${display.label}: ${detail}` : (item?.title ?? display.label);
  }
  const line = title.replace(/\s+/gu, " ").trim();
  return line.length > MAX_STEP_CHARS ? `${line.slice(0, MAX_STEP_CHARS - 1)}…` : line;
}

function planStep(card: ProgressCard | null | undefined): ChatRunProgress["plan"] {
  const steps = card?.steps ?? [];
  const at = steps.findIndex((step) => step.status === "in_progress");
  const step = steps[at];
  return step ? { index: at + 1, total: steps.length, step: step.step } : undefined;
}

export function projectRunProgress(
  host: ProgressHost,
  card?: ProgressCard | null,
  runStartedAt?: number | null,
): ChatRunProgress | null {
  const running = host.toolStreamOrder
    .map((identity) => host.toolStreamById.get(identity))
    .filter(
      (entry): entry is ToolStreamEntry =>
        entry !== undefined &&
        (!host.chatRunId || entry.runId === host.chatRunId) &&
        !entry.parentToolCallId &&
        isRunning(entry),
    );
  // A plan left by an earlier turn says nothing about this one.
  const stale = Boolean(card && runStartedAt && card.updatedAt < runStartedAt);
  const plan = stale ? undefined : planStep(card);
  const current = running.at(-1);
  if (!current && !plan) {
    return null;
  }
  return {
    ...(current ? { step: stepTitle(current) } : {}),
    parallel: running.length,
    agents: running.filter(isAgent).length,
    ...(plan ? { plan } : {}),
  };
}

/** The parts of the working line, most immediate first. */
export function formatRunProgress(
  progress: ChatRunProgress | null | undefined,
  options: { agentsShownElsewhere?: boolean } = {},
): string[] {
  if (!progress) {
    return [];
  }
  const { step, parallel, agents, plan } = progress;
  return [
    step,
    parallel > 1 ? t("chat.runProgress.parallel", { count: String(parallel) }) : undefined,
    agents > 0 && !options.agentsShownElsewhere
      ? agents === 1
        ? t("chat.runProgress.agentOne")
        : t("chat.runProgress.agents", { count: String(agents) })
      : undefined,
    plan
      ? t("chat.runProgress.plan", {
          index: String(plan.index),
          total: String(plan.total),
          step: plan.step,
        })
      : undefined,
  ].filter((part): part is string => Boolean(part));
}

/** Renders compare by identity, so an unchanged projection keeps its object. */
export function retainRunProgress(
  previous: ChatRunProgress | null,
  next: ChatRunProgress | null,
): ChatRunProgress | null {
  return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
}
