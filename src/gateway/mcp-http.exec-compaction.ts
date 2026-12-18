import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { createAgentToolResultMiddlewareRunner } from "../agents/harness/tool-result-middleware.js";
import type {
  AgentToolResultMiddleware,
  OpenClawAgentToolResult,
} from "../plugins/agent-tool-result-middleware-types.js";

// N44: compact noisy exec/process output for claude-cli agents.
//
// claude-cli receives exec via the loopback MCP bridge (mcp__openclaw__exec), a path that does
// NOT run the agent tool-result middleware chain — so tokenjuice (and any tool-result middleware)
// never fires for it. This helper runs that chain at the gateway seam where the FRESH exec result
// is produced, before it is serialized to the client and enters claude-cli's history — the same
// "at production" point tokenjuice's own design relies on, so it is prompt-cache safe.
//
// It reuses the existing "openclaw" runtime (tokenjuice already declares it in its manifest), so
// no new runtime type and no third-party manifest edit are needed. Off by default: opt in with
// OPENCLAW_EXEC_RESULT_COMPACTION=1. Restricted to exec/process, skips failures, and falls back to
// the untouched original result on any middleware error — the exec output is never lost.

const COMPACTABLE_EXEC_TOOL_NAMES = new Set(["exec", "process"]);

export function isExecResultCompactionEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.OPENCLAW_EXEC_RESULT_COMPACTION === "1";
}

export async function compactExecToolResultContent(params: {
  toolName: string;
  toolCallId: string;
  args: Record<string, unknown>;
  cwd?: string;
  isError: boolean;
  result: OpenClawAgentToolResult;
  ctx?: { agentId?: string; sessionId?: string; sessionKey?: string; runId?: string };
  /** Defaults to the OPENCLAW_EXEC_RESULT_COMPACTION gate; pass explicitly in tests. */
  enabled?: boolean;
  /** Test injection; in production the runner loads handlers registered for the runtime. */
  handlers?: AgentToolResultMiddleware[];
}): Promise<OpenClawAgentToolResult> {
  const enabled = params.enabled ?? isExecResultCompactionEnabled();
  if (!enabled || params.isError || !COMPACTABLE_EXEC_TOOL_NAMES.has(params.toolName)) {
    return params.result;
  }
  try {
    const runner = createAgentToolResultMiddlewareRunner(
      { runtime: "openclaw", ...(params.ctx ?? {}) },
      params.handlers,
    );
    const next = await runner.applyToolResultMiddleware({
      toolCallId: params.toolCallId,
      toolName: params.toolName,
      args: params.args,
      cwd: params.cwd,
      isError: params.isError,
      result: params.result,
    });
    // The runner returns a generic failure stub (details.middlewareError) when a handler throws;
    // for exec we prefer the untouched original over a "post-processing error" placeholder.
    if (!next || (isRecord(next.details) && next.details.middlewareError === true)) {
      return params.result;
    }
    return next;
  } catch {
    return params.result;
  }
}
