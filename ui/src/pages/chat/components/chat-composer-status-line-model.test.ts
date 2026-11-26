import { describe, expect, it } from "vitest";
import type { GatewaySessionRow } from "../../../api/types.ts";
import type { ClaudeUsageView } from "../../../components/claude-usage-indicator-model.ts";
import {
  formatTurnElapsed,
  hasComposerStatusLineParts,
  resolveComposerStatusLine,
} from "./chat-composer-status-line-model.ts";

function session(fields: Partial<GatewaySessionRow>): GatewaySessionRow {
  return { key: "agent:main:main", kind: "direct", updatedAt: 1, ...fields } as GatewaySessionRow;
}

const usage: ClaudeUsageView = {
  rows: [
    { key: "0:5h", label: "5h", percent: 42, resetAt: 9_000_000, tone: "ok" },
    { key: "1:Week", label: "Week", percent: 80, tone: "warn" },
  ],
};

describe("resolveComposerStatusLine", () => {
  it("shows model, context, turn time, Claude 5h limit and permission mode", () => {
    const view = resolveComposerStatusLine({
      session: session({
        model: "claude-opus-4-6",
        modelProvider: "claude-cli",
        totalTokens: 50_000,
        contextTokens: 200_000,
        startedAt: 1_000,
      }),
      runActive: true,
      now: 66_000,
      claudeUsage: usage,
      permissionMode: "workspace",
    });
    expect(view).toMatchObject({
      model: "claude-opus-4-6",
      context: { pct: 25, warning: false },
      turnElapsedMs: 65_000,
      fiveHour: { percent: 42, tone: "ok", resetAt: 9_000_000, reached: false },
      permissionMode: "workspace",
    });
  });

  it("hides unknown parts", () => {
    const view = resolveComposerStatusLine({ now: 0 });
    expect(view).toEqual({});
    expect(hasComposerStatusLineParts(view)).toBe(false);
  });

  it("shows no turn time once the run is over", () => {
    expect(
      resolveComposerStatusLine({
        session: session({ startedAt: 1_000, endedAt: 2_000 }),
        runActive: true,
        now: 5_000,
      }).turnElapsedMs,
    ).toBeUndefined();
    expect(
      resolveComposerStatusLine({ session: session({ startedAt: 1_000 }), now: 5_000 })
        .turnElapsedMs,
    ).toBeUndefined();
  });

  it("leaves the Claude limit out for sessions on other providers", () => {
    expect(
      resolveComposerStatusLine({
        session: session({ model: "gpt-5", modelProvider: "openai" }),
        now: 0,
        claudeUsage: usage,
      }).fiveHour,
    ).toBeUndefined();
  });

  it("falls back to the plan windows and marks a rejected 5h turn as reached", () => {
    expect(
      resolveComposerStatusLine({
        session: session({ modelProvider: "anthropic" }),
        now: 0,
        quotaGroups: [
          {
            providers: ["anthropic", "claude-cli"],
            displayName: "Claude",
            windows: [{ label: "5h", usedPercent: 93 }],
            budgets: [],
          },
        ],
      }).fiveHour,
    ).toEqual({ percent: 93, tone: "danger", reached: false });
    expect(
      resolveComposerStatusLine({
        now: 0,
        claudeUsage: {
          rows: [],
          rateLimit: { status: "rejected", limitType: "five_hour", observedAt: 0 },
        },
      }).fiveHour,
    ).toEqual({ percent: 100, tone: "danger", reached: true });
  });
});

describe("formatTurnElapsed", () => {
  it("formats seconds, minutes and hours compactly", () => {
    expect(formatTurnElapsed(8_400)).toBe("8s");
    expect(formatTurnElapsed(125_000)).toBe("2m 05s");
    expect(formatTurnElapsed(3_720_000)).toBe("1h 02m");
  });
});

describe("Claude Code mode in the status line (F49)", () => {
  it("announces non-default modes only", () => {
    const base = { session: session({ model: "claude-opus-4-6" }), now: 0 };
    expect(resolveComposerStatusLine({ ...base, claudeMode: "plan" }).claudeMode).toBe("plan");
    expect(resolveComposerStatusLine({ ...base, claudeMode: "acceptEdits" }).claudeMode).toBe(
      "acceptEdits",
    );
    expect(resolveComposerStatusLine({ ...base, claudeMode: "default" })).not.toHaveProperty(
      "claudeMode",
    );
    expect(resolveComposerStatusLine({ ...base, claudeMode: null })).not.toHaveProperty(
      "claudeMode",
    );
    expect(hasComposerStatusLineParts({ claudeMode: "plan" })).toBe(true);
  });
});

describe("an ACP agent answering the chat (F98)", () => {
  const claudeSession = session({
    model: "claude-opus-4-6",
    modelProvider: "claude-cli",
    totalTokens: 50_000,
    contextTokens: 200_000,
    startedAt: 1_000,
  });

  it("names the agent and its model and drops the session model's context and limits", () => {
    const view = resolveComposerStatusLine({
      session: claudeSession,
      runActive: true,
      now: 6_000,
      claudeUsage: usage,
      permissionMode: "workspace",
      claudeMode: "plan",
      answeringAgent: { label: "Agent X", model: "Some Model 2" },
    });
    expect(view).toEqual({
      agent: { label: "Agent X", model: "Some Model 2" },
      turnElapsedMs: 5_000,
      permissionMode: "workspace",
    });
    expect(hasComposerStatusLineParts(view)).toBe(true);
  });

  it("names the agent alone while its model is unknown", () => {
    const view = resolveComposerStatusLine({
      session: claudeSession,
      now: 0,
      answeringAgent: { label: "Agent X", model: " " },
    });
    expect(view).toEqual({ agent: { label: "Agent X" } });
  });

  it("keeps the session model when no agent answers", () => {
    const view = resolveComposerStatusLine({
      session: claudeSession,
      now: 0,
      answeringAgent: null,
    });
    expect(view.model).toBe("claude-opus-4-6");
    expect(view).not.toHaveProperty("agent");
    expect(view.context?.pct).toBe(25);
  });
});
