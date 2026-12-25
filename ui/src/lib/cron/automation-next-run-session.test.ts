import { describe, it, expect } from "vitest";
import { resolveSessionAutomationNextRun } from "./automation-next-run-session.ts";

const job = (id: string, extra: object) => ({ id, enabled: true, state: {}, ...extra });
const SK = "agent:demo:cron:ABC123";

describe("resolveSessionAutomationNextRun (N48 inc2)", () => {
  it("finds the session's job (case-insensitive) and resolves its next run", () => {
    const jobs = [job("other", {}), job("abc123", { state: { nextRunAtMs: 5_000 } })];
    const run = resolveSessionAutomationNextRun(jobs, SK, 0);
    expect(run.kind).toBe("scheduled");
    expect(run.kind === "scheduled" && run.nextRunAtMs).toBe(5_000);
  });
  it("returns none for a non-automation session key", () => {
    expect(resolveSessionAutomationNextRun([], "agent:demo:dashboard:x", 0).kind).toBe("none");
  });
  it("returns none when the job is not in the loaded list", () => {
    expect(resolveSessionAutomationNextRun([job("zzz", {})], SK, 0).kind).toBe("none");
  });
  it("reflects paused and running jobs", () => {
    expect(resolveSessionAutomationNextRun([job("abc123", { enabled: false })], SK, 0).kind).toBe("paused");
    expect(resolveSessionAutomationNextRun([job("abc123", { state: { runningAtMs: 1 } })], SK, 0).kind).toBe("running");
  });
});
