import { expect, it } from "vitest";
import type { ProgressCard } from "../../../../packages/gateway-protocol/src/index.ts";
import { formatRunProgress, projectRunProgress } from "./chat-run-progress-fork.ts";
import type { ToolStreamEntry } from "./tool-stream-contract.ts";

function host(entries: Partial<ToolStreamEntry>[], chatRunId: string | null = "run") {
  const list = entries.map((entry, index) => ({
    toolCallId: `call-${index}`,
    runId: "run",
    name: "exec",
    startedAt: index,
    receivedAt: index,
    message: {},
    ...entry,
  }));
  return {
    chatRunId,
    toolStreamById: new Map(list.map((entry) => [entry.toolCallId, entry])),
    toolStreamOrder: list.map((entry) => entry.toolCallId),
  };
}

const card = (...steps: [string, "pending" | "in_progress" | "completed"][]) =>
  ({ steps: steps.map(([step, status]) => ({ step, status })) }) as ProgressCard;

it("names the newest running call and counts the ones running with it", () => {
  const progress = projectRunProgress(
    host([
      { resultReceived: true },
      { args: { command: "npm test" } },
      { name: "read", args: { path: "/tmp/b.ts" } },
    ]),
  );
  expect(progress).toMatchObject({ parallel: 2, agents: 0 });
  expect(progress?.step).toContain("/tmp/b.ts");
});

it("prefers the recorded activity title and drops calls whose activity ended", () => {
  const item = { itemId: "i", kind: "tool", title: "Exec", name: "exec" };
  expect(
    projectRunProgress(
      host([
        { activity: [{ ...item, phase: "start", status: "running", meta: "run tests" }] },
        { activity: [{ ...item, phase: "end", status: "completed", meta: "old" }] },
      ]),
    ),
  ).toEqual({ step: "Exec: run tests", parallel: 1, agents: 0 });
});

it("names the tool next to a bare detail", () => {
  const read = { itemId: "i", phase: "start", kind: "tool", status: "running" } as const;
  const progress = projectRunProgress(
    host([{ name: "Read", activity: [{ ...read, title: "Read", meta: "from /tmp/a.jpg" }] }]),
  );
  expect(progress?.step).toBe("Read: /tmp/a.jpg");
});

it("counts agents of Claude and of OpenClaw apart from the calls nested in them", () => {
  const progress = projectRunProgress(
    host([
      { toolCallId: "a", name: "Agent", args: { description: "Survey logs" } },
      { toolCallId: "b", name: "sessions_spawn", args: { label: "Check docs" } },
      { name: "Read", parentToolCallId: "a", args: { path: "/x" } },
    ]),
  );
  expect(progress).toEqual({ step: "Check docs", parallel: 2, agents: 2 });
});

it("leaves out other runs", () => {
  expect(projectRunProgress(host([{ runId: "other" }]))).toBeNull();
});

it("shows the plan step even between calls", () => {
  expect(
    projectRunProgress(
      host([{ resultReceived: true }]),
      card(["Read", "completed"], ["Write", "in_progress"], ["Check", "pending"]),
    ),
  ).toEqual({ parallel: 0, agents: 0, plan: { index: 2, total: 3, step: "Write" } });
});

it("ignores a plan written before the running turn", () => {
  const stale = { ...card(["Write", "in_progress"]), updatedAt: 1_000 } as ProgressCard;
  expect(projectRunProgress(host([]), stale, 2_000)).toBeNull();
  expect(projectRunProgress(host([]), stale, 500)?.plan?.step).toBe("Write");
});

it("puts agents, parallel calls and the plan on the line", () => {
  expect(
    formatRunProgress({
      step: "run tests",
      parallel: 3,
      agents: 2,
      plan: { index: 2, total: 5, step: "Write" },
    }),
  ).toEqual(["run tests", "3 in parallel", "2 agents", "Step 2 of 5: Write"]);
  expect(formatRunProgress({ step: "run tests", parallel: 1, agents: 1 })).toEqual([
    "run tests",
    "1 agent",
  ]);
});
