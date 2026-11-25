import { afterEach, describe, expect, it } from "vitest";
import {
  effectivePinnedAgentFilter,
  filterPinnedRowsByAgent,
  pinnedAgentIds,
  readPinnedAgentFilter,
  setPinnedAgentFilter,
  sidebarAllPinnedSessionRows,
} from "./app-sidebar-pinned-agent-filter.ts";
import type { SidebarRecentSession } from "./app-sidebar-session-types.ts";

const row = (key: string, extra: Partial<SidebarRecentSession> = {}) =>
  ({ key, archived: false, ...extra }) as SidebarRecentSession;

afterEach(() => setPinnedAgentFilter(null));

describe("Pinned section agent filter", () => {
  const rows = [
    row("agent:alpha:a"),
    row("agent:main:b", { agentId: "main" }),
    row("agent:alpha:c"),
    row("agent:beta:d"),
  ];

  it("lists the agents with pins in pin order and filters by the chosen one", () => {
    expect(pinnedAgentIds(rows)).toEqual(["alpha", "main", "beta"]);
    expect(filterPinnedRowsByAgent(rows, null)).toEqual(rows);
    expect(filterPinnedRowsByAgent(rows, "alpha").map((entry) => entry.key)).toEqual([
      "agent:alpha:a",
      "agent:alpha:c",
    ]);
  });

  it("falls back to All for an agent without pins or when pins belong to one agent", () => {
    expect(effectivePinnedAgentFilter(rows, "gone")).toBeNull();
    const single = [row("agent:alpha:a"), row("agent:alpha:b")];
    expect(effectivePinnedAgentFilter(single, "alpha")).toBeNull();
    expect(filterPinnedRowsByAgent(single, "alpha")).toEqual(single);
  });

  it("remembers the choice in this browser", () => {
    setPinnedAgentFilter("beta");
    expect(readPinnedAgentFilter()).toBe("beta");
    expect(globalThis.localStorage?.getItem("openclaw.sidebar.pinnedAgentFilter") ?? "beta").toBe(
      "beta",
    );
    expect(filterPinnedRowsByAgent(rows).map((entry) => entry.key)).toEqual(["agent:beta:d"]);
    setPinnedAgentFilter(null);
    expect(filterPinnedRowsByAgent(rows)).toEqual(rows);
  });

  it("reads session pins only, leaving rail shortcuts and archived pins out", () => {
    const sessionRows = new Map(
      [row("agent:alpha:a"), row("agent:main:b", { archived: true }), row("agent:beta:r")].map(
        (entry) => [entry.key, entry],
      ),
    );
    expect(
      sidebarAllPinnedSessionRows({
        entries: [
          { type: "session", key: "agent:alpha:a" },
          { type: "session", key: "agent:main:b" },
          { type: "session", key: "agent:beta:r", rail: true },
          { type: "plugin", key: "aiwb-eval-runs/eval-runs" },
        ],
        sessionRows,
      }).map((entry) => entry.key),
    ).toEqual(["agent:alpha:a"]);
  });
});
