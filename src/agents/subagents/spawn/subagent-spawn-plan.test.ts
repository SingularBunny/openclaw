import { describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../../../config/types.openclaw.js";
import { resolveConfiguredSubagentRunTimeoutSeconds } from "./subagent-spawn-plan.js";

function cfgWithFloor(runTimeoutSeconds?: number): OpenClawConfig {
  return {
    agents: { defaults: { subagents: runTimeoutSeconds === undefined ? {} : { runTimeoutSeconds } } },
  } as unknown as OpenClawConfig;
}

describe("resolveConfiguredSubagentRunTimeoutSeconds (N59 floor/override)", () => {
  it("returns the configured default when the spawn omits its own (0 = no timeout when unset)", () => {
    expect(resolveConfiguredSubagentRunTimeoutSeconds({ cfg: cfgWithFloor() })).toBe(0);
    expect(resolveConfiguredSubagentRunTimeoutSeconds({ cfg: cfgWithFloor(7200) })).toBe(7200);
  });

  it("raises a per-spawn value below the configured floor up to it", () => {
    expect(
      resolveConfiguredSubagentRunTimeoutSeconds({ cfg: cfgWithFloor(7200), runTimeoutSeconds: 3000 }),
    ).toBe(7200);
  });

  it("keeps a per-spawn value larger than the floor", () => {
    expect(
      resolveConfiguredSubagentRunTimeoutSeconds({ cfg: cfgWithFloor(7200), runTimeoutSeconds: 10_000 }),
    ).toBe(10_000);
  });

  it("lets an explicit 0 (unlimited) win over the floor", () => {
    expect(
      resolveConfiguredSubagentRunTimeoutSeconds({ cfg: cfgWithFloor(7200), runTimeoutSeconds: 0 }),
    ).toBe(0);
  });

  it("leaves a per-spawn value unchanged when no floor is configured", () => {
    expect(
      resolveConfiguredSubagentRunTimeoutSeconds({ cfg: cfgWithFloor(), runTimeoutSeconds: 3000 }),
    ).toBe(3000);
  });

  it("treats a negative or non-finite per-spawn value as omitted", () => {
    expect(
      resolveConfiguredSubagentRunTimeoutSeconds({ cfg: cfgWithFloor(7200), runTimeoutSeconds: -5 }),
    ).toBe(7200);
    expect(
      resolveConfiguredSubagentRunTimeoutSeconds({
        cfg: cfgWithFloor(7200),
        runTimeoutSeconds: Number.NaN,
      }),
    ).toBe(7200);
  });
});
