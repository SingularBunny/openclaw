/* @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import { createDeferred } from "../../../test/helpers/promise.js";
import type { GatewayBrowserClient } from "../api/gateway.ts";
import {
  createGatewayHarness,
  createSessionsHarness,
  mountSidebar,
} from "../test-helpers/app-sidebar.ts";
import "../test-helpers/app-sidebar-suite.ts";
import { domProbe } from "../test-helpers/dom-probe.ts";
import { gatewayHelloForMethods } from "../test-helpers/gateway-methods.ts";
import { setPinnedAgentFilter } from "./app-sidebar-pinned-agent-filter.ts";

// Fork: chip mode lists the pins of every agent (upstream #201207 showed only the selected
// agent's), resolving an off-list pin through its descriptor, and the Pinned header filters by agent.
it("lists a descriptor-only pin of another agent in chip mode and filters pins by agent", async () => {
  const gateway = createGatewayHarness({} as GatewayBrowserClient);
  const sessions = createSessionsHarness("main", ["agent:main:main", "agent:main:mine"]);
  const result = sessions.sessions.state.result!;
  const key = "agent:other:unloaded";
  const pending = createDeferred<Awaited<ReturnType<typeof sessions.sessions.describe>>>();
  const read = vi.spyOn(sessions.sessions, "describe").mockReturnValue(pending.promise);
  const { sidebar } = await mountSidebar(gateway.gateway, sessions.sessions, "panel");
  const dom = domProbe(sidebar);
  const entries = ["session:agent:main:mine", `session:${key}`];
  try {
    gateway.publish({
      hello: gatewayHelloForMethods(["sessions.describe"], ["operator.sessions.read"]),
    });
    Object.assign(sidebar, { connected: true, sidebarAgentsMode: "chip", sidebarEntries: entries });
    await sidebar.updateComplete;
    pending.resolve({ session: { ...result.sessions[1]!, key, label: "Other agent pin" } });
    const rows = () => [...dom.all('[data-session-section="pinned"] .sidebar-recent-session')];
    const pins = () => rows().map((row) => row.getAttribute("data-session-key"));
    await vi.waitFor(() => expect(pins()).toEqual(["agent:main:mine", key]));
    expect(rows()[1]?.textContent).toContain("Other agent pin");
    expect(read).toHaveBeenCalledWith({ key });

    const filter = () => dom.query<HTMLSelectElement>("[data-pinned-agent-filter]")!;
    expect([...filter().options].map((option) => option.value)).toEqual(["", "main", "other"]);
    for (const [value, expected] of [
      ["other", [key]],
      ["", ["agent:main:mine", key]],
    ] as const) {
      filter().value = value;
      filter().dispatchEvent(new Event("change", { bubbles: true }));
      await vi.waitFor(() => expect(pins()).toEqual(expected));
    }
    expect(sidebar.sidebarEntries).toEqual(entries);
  } finally {
    setPinnedAgentFilter(null);
  }
});
