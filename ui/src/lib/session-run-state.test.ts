// Control UI tests cover session run state behavior.
import { describe, expect, it } from "vitest";
import { isSessionRowVisuallyActive, isSessionRunStateActive } from "./session-run-state.ts";

describe("isSessionRunStateActive", () => {
  it("uses explicit live-run state over stale running status", () => {
    expect(isSessionRunStateActive({ status: "running", hasActiveRun: false })).toBe(false);
    expect(isSessionRunStateActive({ status: "running", hasActiveRun: true })).toBe(true);
  });

  it("keeps terminal status authoritative over stale active flags", () => {
    expect(isSessionRunStateActive({ status: "done", hasActiveRun: true })).toBe(false);
    expect(isSessionRunStateActive({ status: "failed", hasActiveRun: true })).toBe(false);
    expect(isSessionRunStateActive({ status: "killed", hasActiveRun: true })).toBe(false);
    expect(isSessionRunStateActive({ status: "timeout", hasActiveRun: true })).toBe(false);
  });

  it("keeps legacy running status active when no live-run flag exists", () => {
    expect(isSessionRunStateActive({ status: "running" })).toBe(true);
    expect(isSessionRunStateActive({ hasActiveRun: true })).toBe(true);
  });

  it("keeps queued work active before execution starts", () => {
    expect(isSessionRunStateActive({ status: "queued", hasActiveRun: true })).toBe(true);
    expect(isSessionRunStateActive({ status: "queued" })).toBe(true);
  });
});

describe("isSessionRowVisuallyActive (N60: chat stays active while background agents run)", () => {
  it("keeps a yielded parent active while a child run is still live", () => {
    // A parent that yielded to await subagents reads inactive on its own run...
    expect(isSessionRowVisuallyActive({ status: "running", hasActiveRun: false })).toBe(false);
    // ...but a live subagent keeps the chat visually working.
    expect(
      isSessionRowVisuallyActive({ status: "running", hasActiveRun: false, hasActiveSubagentRun: true }),
    ).toBe(true);
  });

  it("shows a parent whose own run ended as active only while a child run is live", () => {
    expect(isSessionRowVisuallyActive({ status: "done" })).toBe(false);
    expect(isSessionRowVisuallyActive({ status: "done", hasActiveSubagentRun: true })).toBe(true);
  });

  it("matches isSessionRunStateActive when no subagent run is live", () => {
    expect(isSessionRowVisuallyActive({ hasActiveRun: true })).toBe(true);
    expect(isSessionRowVisuallyActive({ status: "failed", hasActiveSubagentRun: false })).toBe(false);
  });
});
