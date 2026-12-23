import { describe, expect, it } from "vitest";
import { activeWorkExceedsLimit, renderGatewayActiveWork } from "./active-work-format.js";

describe("activeWorkExceedsLimit", () => {
  it.each([
    [0, 0, false],
    [1, 0, true],
    [2, 3, false],
    [3, 3, false],
    [5, 3, true],
  ])("activeWork=%i max=%i → %s", (activeWork, max, expected) => {
    expect(activeWorkExceedsLimit(activeWork, max)).toBe(expected);
  });

  it("treats a negative limit as zero", () => {
    expect(activeWorkExceedsLimit(1, -5)).toBe(true);
    expect(activeWorkExceedsLimit(0, -5)).toBe(false);
  });
});

describe("renderGatewayActiveWork", () => {
  it("reports idle when there is no active work", () => {
    const lines = renderGatewayActiveWork({ activeWork: 0, activeTurns: 0, blockers: [] }, false);
    expect(lines.join("\n")).toContain("idle");
  });

  it("reports the counts and blockers when busy", () => {
    const lines = renderGatewayActiveWork(
      { activeWork: 3, activeTurns: 2, blockers: ["2 running agent turn(s)", "1 pending reply"] },
      false,
    );
    const body = lines.join("\n");
    expect(body).toContain("active work: 3");
    expect(body).toContain("running turns: 2");
    expect(body).toContain("2 running agent turn(s)");
    expect(body).toContain("1 pending reply");
  });

  it("notes maintenance mode when active", () => {
    const lines = renderGatewayActiveWork(
      { activeWork: 0, activeTurns: 0, blockers: [], active: true },
      false,
    );
    expect(lines.join("\n")).toContain("maintenance mode is ON");
  });
});
