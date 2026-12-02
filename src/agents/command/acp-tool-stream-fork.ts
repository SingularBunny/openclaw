import type { AcpRuntimeEvent } from "@openclaw/acp-core/runtime/types";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { emitAgentEvent } from "../../infra/agent-events.js";

/**
 * Fork (F114): an ACP turn's tool calls go to the chat as stream "tool" start/result events, the
 * same shape a native tool call has. Without them a chat answered by an ACP agent (Junie) showed
 * no progress line: its first answer text hides the working indicator, and only newer tool
 * activity brings it back. The text tool summaries of the ACP projector stay as they are.
 */
type AcpToolStreamIdentity = { runId: string; sessionKey?: string; agentId?: string };

/** Native tool name and arguments for an ACP tool kind, so the step reads like a native one. */
function nativeTool(
  kind: string | undefined,
  title: string | undefined,
): { name: string; args?: Record<string, string> } {
  const detail = (key: string) => (title ? { [key]: title } : undefined);
  switch (kind) {
    case "execute":
      return { name: "bash", args: detail("command") };
    case "read":
      return { name: "read", args: detail("path") };
    case "edit":
      return { name: "edit", args: detail("path") };
    case "search":
      return { name: "grep", args: detail("pattern") };
    case "fetch":
      return { name: "web_fetch", args: detail("url") };
    default:
      return { name: "acp_tool", args: detail("name") };
  }
}

function identity(params: AcpToolStreamIdentity) {
  return {
    runId: params.runId,
    ...(params.sessionKey ? { sessionKey: params.sessionKey } : {}),
    ...(params.agentId ? { agentId: params.agentId } : {}),
  };
}

/** Start of an ACP tool call; returns the native name the result has to repeat. */
export function emitAcpToolStreamStart(
  params: AcpToolStreamIdentity & { toolCallId: string; auditOnly?: boolean },
  event: Extract<AcpRuntimeEvent, { type: "tool_call" }>,
): string {
  const tool = nativeTool(event.kind, normalizeOptionalString(event.title));
  if (!params.auditOnly) {
    emitAgentEvent({
      ...identity(params),
      stream: "tool",
      data: {
        phase: "start",
        name: tool.name,
        toolCallId: params.toolCallId,
        ...(tool.args ? { args: tool.args } : {}),
      },
    });
  }
  return tool.name;
}

/** End of an ACP tool call: completed, failed, cancelled, or still open when the turn ended. */
export function emitAcpToolStreamResult(
  params: AcpToolStreamIdentity & { toolCallId: string; auditOnly?: boolean },
  name: string,
  isError: boolean,
): void {
  if (params.auditOnly) {
    return;
  }
  emitAgentEvent({
    ...identity(params),
    stream: "tool",
    data: { phase: "result", name, toolCallId: params.toolCallId, isError },
  });
}
