// Fork (N20): when a provider's short usage window is about to run out, every running turn on that
// provider is asked to stop on an intermediate result, so the limit does not cut it off mid-work.
import { resolveSessionAgentId } from "../agents/agent-scope.js";
import {
  captureSessionEventTargetForHost,
  enqueueSessionEventForHost,
} from "../auto-reply/reply/session-event-handoff.js";
import { resolveSessionStorePathCore } from "../config/sessions/paths.js";
import { readSessionEntryReadOnlyInWorker } from "../config/sessions/session-entry-read-runtime.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import {
  onProviderLimitReached,
  onProviderLimitWrapUp,
  type ProviderLimitWrapUp,
} from "../infra/provider-usage.limit-wrapup.js";
import { resolveUsageProviderId } from "../infra/provider-usage.shared.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { withPluginRuntimeGatewayContextResolver } from "../plugins/runtime/gateway-request-scope.js";
import { runWithGatewayIndependentRootWorkAdmission } from "../process/gateway-work-admission.js";
import { getSessionControllerEntryForOperation } from "../sessions/session-controller.identity.js";
import { activeSessionOperations } from "../sessions/session-controller.state.js";
import type { GatewayRequestContext } from "./server-methods/types.js";
import { canResumeSession } from "./session-restart-resume.js";
import { prepareSessionSystemTurnAuthority } from "./session-system-turn-authority.js";
import {
  usageLimitContinueEnabled,
  type UsageLimitHold,
  type UsageLimitHolds,
} from "./usage-limit-hold-fork.js";

const log = createSubsystemLogger("usage-limit");

export const USAGE_LIMIT_WRAPUP_TEXT =
  "The provider's usage limit is almost used up and this turn may be cut off. Finish the piece in hand, start nothing long and no subagents, then stop: say what is done and what is left, and that the usage limit is the reason.";

/** The line the chat shows for it. */
const USAGE_LIMIT_WRAPUP_DISPLAY_TEXT =
  "Usage limit almost used up: the model was asked to stop on an intermediate result.";

type WrapUpOperation = {
  readonly key: string;
  readonly result: unknown;
  readonly toolAuthorityRoute?: { readonly provider: string };
};

type WrapUpDeps<T extends WrapUpOperation> = {
  operations: () => Iterable<T>;
  steer: (operation: T, text: string, event: ProviderLimitWrapUp) => Promise<{ status: string }>;
  /** Keeps the turn to go on with it after the reset. */
  hold?: (operation: T, event: ProviderLimitWrapUp) => Promise<void>;
  warn?: (message: string) => void;
};

function runningTurns<T extends WrapUpOperation>(
  event: ProviderLimitWrapUp,
  deps: WrapUpDeps<T>,
): T[] {
  return [...deps.operations()].filter(
    ({ result, toolAuthorityRoute }) =>
      !result && resolveUsageProviderId(toolAuthorityRoute?.provider) === event.provider,
  );
}

/** Turns the limit cuts off before they could stop by themselves. */
async function holdRunningTurns<T extends WrapUpOperation>(
  event: ProviderLimitWrapUp,
  deps: WrapUpDeps<T>,
): Promise<void> {
  await Promise.all(
    runningTurns(event, deps).map(async (operation) => {
      try {
        await deps.hold?.(operation, event);
      } catch (error) {
        deps.warn?.(`usage limit hold failed: ${operation.key}: ${String(error)}`);
      }
    }),
  );
}

async function askRunningTurns<T extends WrapUpOperation>(
  event: ProviderLimitWrapUp,
  deps: WrapUpDeps<T>,
): Promise<void> {
  await Promise.all(
    runningTurns(event, deps).map(async (operation) => {
      try {
        const { status } = await deps.steer(operation, USAGE_LIMIT_WRAPUP_TEXT, event);
        if (status !== "accepted") {
          deps.warn?.(`usage limit note not accepted: ${operation.key} status=${status}`);
          return;
        }
        await deps.hold?.(operation, event);
      } catch (error) {
        deps.warn?.(`usage limit note failed: ${operation.key}: ${String(error)}`);
      }
    }),
  );
}

/** Returns a function that stops asking. */
export function startUsageLimitWrapUp<T extends WrapUpOperation>(deps: WrapUpDeps<T>): () => void {
  const stopAsking = onProviderLimitWrapUp((event) => void askRunningTurns(event, deps));
  const stopHolding = onProviderLimitReached((event) => void holdRunningTurns(event, deps));
  return () => {
    stopAsking();
    stopHolding();
  };
}

function displayText(resetAt: number): string {
  const time = new Date(resetAt + 60_000).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  return usageLimitContinueEnabled()
    ? `${USAGE_LIMIT_WRAPUP_DISPLAY_TEXT} The chat goes on by itself after ${time}; a new message or Stop cancels that.`
    : `${USAGE_LIMIT_WRAPUP_DISPLAY_TEXT} The limit resets at ${time}.`;
}

/** Asks the turns of this Gateway through the hidden guidance plugins use to steer a run. */
export function startGatewayUsageLimitWrapUp(
  getRuntimeConfig: () => OpenClawConfig,
  holds: UsageLimitHolds,
): () => void {
  return startUsageLimitWrapUp({
    operations: activeSessionOperations,
    steer: async (operation, text, event) => {
      const { steerPluginActiveRun } = await import("../plugins/host-hook-steering.js");
      const outcome = await steerPluginActiveRun({
        cfg: getRuntimeConfig(),
        pluginId: "usage-limit",
        pluginName: "Usage limit",
        input: {
          sessionKey: operation.key,
          text,
          displayText: displayText(event.resetAt),
        },
        assertCurrent: () => {},
      });
      return { status: outcome.steered ? "accepted" : outcome.reason };
    },
    hold: async (operation, event) => {
      const agentId =
        operation.agentId ??
        resolveSessionAgentId({ config: getRuntimeConfig(), sessionKey: operation.key });
      const target = getSessionControllerEntryForOperation(operation).target;
      await holds.add({
        sessionKey: operation.key,
        sessionId: operation.sessionId,
        agentId,
        storePath:
          target?.physicalStorePath ??
          target?.storeScope ??
          resolveSessionStorePathCore(getRuntimeConfig().session?.store, { agentId }),
        provider: event.provider,
        resetAt: event.resetAt,
        heldAt: Date.now(),
      });
    },
    warn: (message) => log.warn(message),
  });
}

/** Continues held chats the way a Gateway restart continues interrupted ones. */
export async function releaseGatewayUsageLimitHolds(
  holds: UsageLimitHolds,
  context: GatewayRequestContext,
  signal: AbortSignal,
): Promise<void> {
  const running = new Set([...activeSessionOperations()].map(({ key }) => key));
  await holds.release({
    read: async (hold) => {
      const entry = await readSessionEntryReadOnlyInWorker({ ...hold, projection: "list" }, () =>
        signal.throwIfAborted(),
      );
      return {
        sessionId: entry?.sessionId,
        startedAt: entry?.startedAt,
        running: running.has(hold.sessionKey),
        stoppedByUser: entry?.abortedLastRun === true || entry?.status === "killed",
        resumable: entry !== undefined && canResumeSession(hold.sessionKey, entry),
      };
    },
    resume: (hold, text) =>
      runWithGatewayIndependentRootWorkAdmission(
        () => resumeHeldChat(hold, text, context, signal),
        "usage-limit:resume",
        signal,
      ),
  });
}

async function resumeHeldChat(
  hold: UsageLimitHold,
  text: string,
  context: GatewayRequestContext,
  signal: AbortSignal,
): Promise<void> {
  const { agentId, sessionKey, sessionId, storePath } = hold;
  const authority = await prepareSessionSystemTurnAuthority({
    context,
    agentId,
    sessionKey,
    sessionId,
    storePath,
    assertCurrent: () => signal.throwIfAborted(),
  });
  let release = () => authority?.release();
  try {
    const captured = await captureSessionEventTargetForHost(agentId, sessionKey, {
      operatorAuthority: authority?.authority,
      assertCurrent: () => signal.throwIfAborted(),
    });
    if (captured.sessionId !== sessionId) {
      throw new Error("the chat was reset");
    }
    const receipt = withPluginRuntimeGatewayContextResolver(context.resolveGatewayContext, () =>
      enqueueSessionEventForHost(text, {
        agentId,
        sessionKey,
        source: "restart",
        expectedTarget: captured,
        abortSignal: signal,
      }),
    );
    const retained = release;
    release = () => undefined;
    void receipt.settled.catch(() => undefined).finally(retained);
    const accepted = await receipt.accepted;
    if (!accepted.ok) {
      throw new Error(accepted.error);
    }
    log.info(`usage limit reset: continued ${sessionKey}`);
  } finally {
    release();
  }
}
