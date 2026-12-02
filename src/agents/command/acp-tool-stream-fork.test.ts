import { afterEach, describe, expect, it } from "vitest";
import {
  onAgentEvent,
  resetAgentEventsForTest,
  type AgentEventPayload,
} from "../../infra/agent-events.js";
import {
  createAcpToolLifecycleTracker,
  emitAcpLifecycleEnd,
  emitAcpLifecycleStart,
  emitAcpRuntimeEvent,
} from "./acp-lifecycle.js";

// F114: a chat answered by an ACP agent (Junie) showed no progress line, because its tool calls
// never reached the chat as stream "tool" events the way a Claude CLI turn's calls do.
function captureToolEvents() {
  const seen: AgentEventPayload[] = [];
  const stop = onAgentEvent((evt) => {
    if (evt.stream === "tool") {
      seen.push(evt);
    }
  });
  return { seen, stop };
}

const run = { runId: "run-acp-1", sessionKey: "agent:demo:main" };

function toolCall(fields: Record<string, unknown>) {
  return { type: "tool_call" as const, text: "", ...fields };
}

describe("ACP tool calls in the chat tool stream (F114)", () => {
  afterEach(() => resetAgentEventsForTest());

  it("a shell call of an ACP turn starts and finishes like a native tool call", () => {
    const { seen, stop } = captureToolEvents();
    const toolTracker = createAcpToolLifecycleTracker();
    emitAcpLifecycleStart({ ...run, startedAt: Date.now() });
    emitAcpRuntimeEvent({
      ...run,
      toolTracker,
      event: toolCall({
        tag: "tool_call",
        toolCallId: "t1",
        kind: "execute",
        title: "sleep 25; echo a",
        status: "in_progress",
      }),
    });
    emitAcpRuntimeEvent({
      ...run,
      toolTracker,
      event: toolCall({ tag: "tool_call_update", toolCallId: "t1", status: "completed" }),
    });
    stop();
    expect(seen.map((e) => [e.runId, e.sessionKey, e.data.phase, e.data.toolCallId])).toEqual([
      ["run-acp-1", "agent:demo:main", "start", "t1"],
      ["run-acp-1", "agent:demo:main", "result", "t1"],
    ]);
    expect(seen[0]?.data).toMatchObject({ name: "bash", args: { command: "sleep 25; echo a" } });
    expect(seen[1]?.data).toMatchObject({ name: "bash", isError: false });
  });

  it("other kinds keep their title as the step detail", () => {
    const { seen, stop } = captureToolEvents();
    const toolTracker = createAcpToolLifecycleTracker();
    for (const [id, kind, title] of [
      ["r", "read", "src/a.ts"],
      ["s", "search", "TODO"],
      ["o", "think", "Plan the work"],
    ]) {
      emitAcpRuntimeEvent({
        ...run,
        toolTracker,
        event: toolCall({ tag: "tool_call", toolCallId: id, kind, title }),
      });
    }
    stop();
    expect(seen.map((e) => [e.data.name, e.data.args])).toEqual([
      ["read", { path: "src/a.ts" }],
      ["grep", { pattern: "TODO" }],
      ["acp_tool", { name: "Plan the work" }],
    ]);
  });

  it("an audit-only ACP run adds nothing to the chat", () => {
    const { seen, stop } = captureToolEvents();
    emitAcpRuntimeEvent({
      ...run,
      auditOnly: true,
      toolTracker: createAcpToolLifecycleTracker(),
      event: toolCall({ tag: "tool_call", toolCallId: "t1", kind: "execute", title: "ls" }),
    });
    stop();
    expect(seen).toEqual([]);
  });

  it("a call still open when the turn ends is closed as failed, not left running", () => {
    const { seen, stop } = captureToolEvents();
    const toolTracker = createAcpToolLifecycleTracker();
    emitAcpRuntimeEvent({
      ...run,
      toolTracker,
      event: toolCall({ tag: "tool_call", toolCallId: "t9", kind: "execute", title: "sleep 99" }),
    });
    emitAcpLifecycleEnd({
      ...run,
      toolTracker,
      endFields: { aborted: true, stopReason: "stop" } as never,
    });
    stop();
    expect(seen.map((e) => [e.data.phase, e.data.toolCallId, e.data.isError])).toEqual([
      ["start", "t9", undefined],
      ["result", "t9", true],
    ]);
  });
});
