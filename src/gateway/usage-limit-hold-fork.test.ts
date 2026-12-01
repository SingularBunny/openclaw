import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  heldSessionObstacle,
  USAGE_LIMIT_CONTINUE_TEXT,
  usageLimitContinueEnabled,
  UsageLimitHolds,
  type HeldSessionState,
  type UsageLimitHold,
} from "./usage-limit-hold-fork.js";

const HELD = 1_000_000;
const RESET = HELD + 40 * 60_000;
const hold: UsageLimitHold = {
  sessionKey: "agent:main:chat",
  sessionId: "s1",
  agentId: "main",
  storePath: "/store",
  provider: "anthropic",
  resetAt: RESET,
  heldAt: HELD,
};
const idle: HeldSessionState = {
  sessionId: "s1",
  startedAt: HELD - 60_000,
  running: false,
  stoppedByUser: false,
  resumable: true,
};

describe("usage limit hold", () => {
  let dir: string;
  let file: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "limit-hold-"));
    file = path.join(dir, "holds.json");
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  const open = (warn = vi.fn()) => new UsageLimitHolds(file, warn);
  const release = (
    holds: UsageLimitHolds,
    now: number,
    state: HeldSessionState = idle,
    enabled = true,
  ) => {
    const resume = vi.fn(async () => {});
    return holds.release({ read: async () => state, resume, now, enabled }).then(() => resume);
  };

  it("is off unless it is switched on", () => {
    expect(usageLimitContinueEnabled({})).toBe(false);
    expect(usageLimitContinueEnabled({ OPENCLAW_LIMIT_CONTINUE: "0" })).toBe(false);
    expect(usageLimitContinueEnabled({ OPENCLAW_LIMIT_CONTINUE: "1" })).toBe(true);
  });

  it("continues a chat once, a minute after the reset", async () => {
    const holds = open();
    await holds.add(hold);
    expect(await release(holds, RESET)).not.toHaveBeenCalled();
    expect(await release(holds, RESET + 60_000)).toHaveBeenCalledWith(
      hold,
      USAGE_LIMIT_CONTINUE_TEXT,
    );
    expect(await release(holds, RESET + 120_000)).not.toHaveBeenCalled();
  });

  it("survives a Gateway restart and does not continue twice after one", async () => {
    await open().add(hold);
    const restarted = open();
    expect(restarted.list()).toEqual([hold]);
    expect(await release(restarted, RESET + 60_000)).toHaveBeenCalledOnce();
    expect(open().list()).toEqual([]);
  });

  it("drops the hold when continuing is off or the reset is long past", async () => {
    const off = open();
    await off.add(hold);
    expect(await release(off, RESET + 60_000, idle, false)).not.toHaveBeenCalled();
    expect(off.list()).toEqual([]);
    await off.add(hold);
    expect(await release(off, RESET + 13 * 3_600_000)).not.toHaveBeenCalled();
  });

  it("leaves alone a chat that moved on, was reset, stopped or cannot be resumed", () => {
    expect(heldSessionObstacle(hold, idle)).toBeUndefined();
    for (const change of [
      { sessionId: "s2" },
      { startedAt: HELD + 1 },
      { running: true },
      { stoppedByUser: true },
      { resumable: false },
    ]) {
      expect(heldSessionObstacle(hold, { ...idle, ...change })).toEqual(expect.any(String));
    }
  });

  it("goes on with the other chats when one fails", async () => {
    const warn = vi.fn();
    const holds = open(warn);
    await holds.add(hold);
    await holds.add({ ...hold, sessionKey: "agent:main:other" });
    const resume = vi.fn(async (held: UsageLimitHold) => {
      if (held.sessionKey === hold.sessionKey) {
        throw new Error("no");
      }
    });
    await holds.release({ read: async () => idle, resume, now: RESET + 60_000, enabled: true });
    expect(resume).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("starts empty from a damaged file", async () => {
    await fs.writeFile(file, '{"holds":[{"sessionKey":1}, null]}');
    expect(open().list()).toEqual([]);
  });
});
