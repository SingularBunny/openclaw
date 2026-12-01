// Fork (N20): when a provider's short usage window is about to run out, every running turn on that
// provider is asked to stop on an intermediate result, so the limit does not cut it off mid-work.
import type { OpenClawConfig } from "../config/types.openclaw.js";
import {
  onProviderLimitWrapUp,
  type ProviderLimitWrapUp,
} from "../infra/provider-usage.limit-wrapup.js";
import { resolveUsageProviderId } from "../infra/provider-usage.shared.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { activeSessionOperations } from "../sessions/session-controller.state.js";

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
  steer: (operation: T, text: string) => Promise<{ status: string }>;
  warn?: (message: string) => void;
};

async function askRunningTurns<T extends WrapUpOperation>(
  event: ProviderLimitWrapUp,
  deps: WrapUpDeps<T>,
): Promise<void> {
  const running = [...deps.operations()].filter(
    ({ result, toolAuthorityRoute }) =>
      !result && resolveUsageProviderId(toolAuthorityRoute?.provider) === event.provider,
  );
  await Promise.all(
    running.map(async (operation) => {
      try {
        const { status } = await deps.steer(operation, USAGE_LIMIT_WRAPUP_TEXT);
        if (status !== "accepted") {
          deps.warn?.(`usage limit note not accepted: ${operation.key} status=${status}`);
        }
      } catch (error) {
        deps.warn?.(`usage limit note failed: ${operation.key}: ${String(error)}`);
      }
    }),
  );
}

/** Returns a function that stops asking. */
export function startUsageLimitWrapUp<T extends WrapUpOperation>(deps: WrapUpDeps<T>): () => void {
  return onProviderLimitWrapUp((event) => void askRunningTurns(event, deps));
}

/** Asks the turns of this Gateway through the hidden guidance plugins use to steer a run. */
export function startGatewayUsageLimitWrapUp(getRuntimeConfig: () => OpenClawConfig): () => void {
  return startUsageLimitWrapUp({
    operations: activeSessionOperations,
    steer: async (operation, text) => {
      const { steerPluginActiveRun } = await import("../plugins/host-hook-steering.js");
      const outcome = await steerPluginActiveRun({
        cfg: getRuntimeConfig(),
        pluginId: "usage-limit",
        pluginName: "Usage limit",
        input: {
          sessionKey: operation.key,
          text,
          displayText: USAGE_LIMIT_WRAPUP_DISPLAY_TEXT,
        },
        assertCurrent: () => {},
      });
      return { status: outcome.steered ? "accepted" : outcome.reason };
    },
    warn: (message) => log.warn(message),
  });
}
