import { describe, it, expect } from "vitest";
import { buildHostFileMediaUrl } from "./chat-session-workspace.ts";

describe("N57 buildHostFileMediaUrl (open-half scope)", () => {
  const state = { sessionKey: "agent:obsidian:dashboard:214d6993", resourceBasePath: "" } as never;

  it("includes source, sessionKey, agentId, messageId so the route can authorize via message association", () => {
    const url = buildHostFileMediaUrl(state, {
      path: "/home/user/Downloads/n57-open-test.txt",
      messageEntryId: "c3bd3ad3",
    } as never);
    const q = new URL(url, "http://x").searchParams;
    expect(q.get("source")).toBe("/home/user/Downloads/n57-open-test.txt");
    expect(q.get("sessionKey")).toBe("agent:obsidian:dashboard:214d6993");
    expect(q.get("agentId")).toBe("obsidian");
    expect(q.get("messageId")).toBe("c3bd3ad3");
  });

  it("prefers an explicit target.sessionKey over the host session", () => {
    const url = buildHostFileMediaUrl(state, {
      path: "/home/user/Downloads/x.txt",
      sessionKey: "agent:main:other",
      messageEntryId: "m1",
    } as never);
    const q = new URL(url, "http://x").searchParams;
    expect(q.get("sessionKey")).toBe("agent:main:other");
    expect(q.get("agentId")).toBe("main");
  });
});
