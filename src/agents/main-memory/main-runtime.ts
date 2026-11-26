// Fork: the runtime of the agent's main (default) model, e.g. `claude-cli` when its default model
// runs through Claude Code. Its memory is the one other models are given (context.ts).
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { resolveModelAgentRuntimeMetadata } from "../agent-runtime-metadata.js";

export function resolveAgentMainRuntime(
  config: OpenClawConfig | undefined,
  agentId: string | undefined,
): string | undefined {
  if (!config || !agentId) {
    return undefined;
  }
  try {
    return resolveModelAgentRuntimeMetadata({ cfg: config, agentId }).id;
  } catch {
    // No resolvable default model: nothing to share.
    return undefined;
  }
}
