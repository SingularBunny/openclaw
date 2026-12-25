import { describe, it, expect } from "vitest";
import { formatAutomationNextRun } from "./automation-next-run-format.ts";
import type { AutomationNextRun } from "./automation-next-run.ts";

const stub = { relative: () => "через 2 ч", absolute: () => "завтра 04:00" };
const scheduled: AutomationNextRun = { kind: "scheduled", nextRunAtMs: 1_000, dayOffset: 1 };

describe("formatAutomationNextRun (N48 inc2)", () => {
  it("sidebar shows only the compact countdown", () => {
    expect(formatAutomationNextRun(scheduled, "sidebar", stub)).toBe("через 2 ч");
  });
  it("header shows the absolute time and the countdown", () => {
    expect(formatAutomationNextRun(scheduled, "header", stub)).toBe("завтра 04:00 · через 2 ч");
  });
  it("paused renders a dash in both variants", () => {
    expect(formatAutomationNextRun({ kind: "paused" }, "sidebar", stub)).toBe("—");
    expect(formatAutomationNextRun({ kind: "paused" }, "header", stub)).toBe("—");
  });
  it("running and none render nothing", () => {
    expect(formatAutomationNextRun({ kind: "running" }, "header", stub)).toBeNull();
    expect(formatAutomationNextRun({ kind: "none" }, "sidebar", stub)).toBeNull();
  });
});
