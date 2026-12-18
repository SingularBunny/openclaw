import { describe, it, expect } from "vitest";
import {
  isExecResultCompactionEnabled,
  compactExecToolResultContent,
} from "./mcp-http.exec-compaction.js";
import type {
  AgentToolResultMiddleware,
  OpenClawAgentToolResult,
} from "../plugins/agent-tool-result-middleware-types.js";

function makeOriginal(): OpenClawAgentToolResult {
  return {
    content: [{ type: "text", text: "noisy ".repeat(100) + "ERROR boom" }],
    details: { status: "completed", exitCode: 0 },
  };
}

// Stub middleware: compacts content to a marker, keeps details intact.
const compactor: AgentToolResultMiddleware = (event) => ({
  result: { ...event.result, content: [{ type: "text", text: "COMPACTED" }] },
});

const base = { toolCallId: "t1", args: { command: "git diff" }, cwd: "/tmp", ctx: {} };

describe("isExecResultCompactionEnabled", () => {
  it("is true only for the exact opt-in value '1'", () => {
    expect(isExecResultCompactionEnabled({ OPENCLAW_EXEC_RESULT_COMPACTION: "1" })).toBe(true);
    expect(isExecResultCompactionEnabled({ OPENCLAW_EXEC_RESULT_COMPACTION: "0" })).toBe(false);
    expect(isExecResultCompactionEnabled({ OPENCLAW_EXEC_RESULT_COMPACTION: "true" })).toBe(false);
    expect(isExecResultCompactionEnabled({})).toBe(false);
  });
});

describe("compactExecToolResultContent", () => {
  it("disabled → returns the exact original result (identity), even for exec", async () => {
    const original = makeOriginal();
    const out = await compactExecToolResultContent({
      ...base, toolName: "exec", isError: false, result: original, enabled: false, handlers: [compactor],
    });
    expect(out).toBe(original);
  });

  it("non-exec tool → original unchanged", async () => {
    const original = makeOriginal();
    const out = await compactExecToolResultContent({
      ...base, toolName: "message", isError: false, result: original, enabled: true, handlers: [compactor],
    });
    expect(out).toBe(original);
  });

  it("error result → original (failures are not recompacted here)", async () => {
    const original = makeOriginal();
    const out = await compactExecToolResultContent({
      ...base, toolName: "exec", isError: true, result: original, enabled: true, handlers: [compactor],
    });
    expect(out).toBe(original);
  });

  it("exec + enabled → content compacted, details preserved", async () => {
    const original = makeOriginal();
    const out = await compactExecToolResultContent({
      ...base, toolName: "exec", isError: false, result: original, enabled: true, handlers: [compactor],
    });
    expect(out.content).toEqual([{ type: "text", text: "COMPACTED" }]);
    expect(out.details).toEqual({ status: "completed", exitCode: 0 });
  });

  it("process tool is also compacted", async () => {
    const original = makeOriginal();
    const out = await compactExecToolResultContent({
      ...base, toolName: "process", isError: false, result: original, enabled: true, handlers: [compactor],
    });
    expect(out.content).toEqual([{ type: "text", text: "COMPACTED" }]);
  });

  it("no middleware handlers → original (no-op)", async () => {
    const original = makeOriginal();
    const out = await compactExecToolResultContent({
      ...base, toolName: "exec", isError: false, result: original, enabled: true, handlers: [],
    });
    expect(out).toBe(original);
  });

  it("middleware throws → fallback to the original result", async () => {
    const original = makeOriginal();
    const thrower: AgentToolResultMiddleware = () => {
      throw new Error("boom");
    };
    const out = await compactExecToolResultContent({
      ...base, toolName: "exec", isError: false, result: original, enabled: true, handlers: [thrower],
    });
    expect(out).toBe(original);
  });
});
