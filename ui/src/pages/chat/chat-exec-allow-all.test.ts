import { describe, expect, it, vi } from "vitest";

const access = vi.hoisted(() => ({ admin: true }));
vi.mock("../../lib/gateway-methods.ts", () => ({
  canCallGatewayMethod: (_snapshot: unknown, _method: string, scope: string) =>
    scope !== "operator.admin" || access.admin,
}));

import {
  buildChatExecAllowAllToggle,
  refreshChatExecAllowAll,
  setChatExecAllowAll,
} from "./chat-exec-allow-all.ts";
import type { ChatPageHost } from "./chat-state-host.ts";

const SESSION = "agent:main:main";

function createChat() {
  let allowAll = false;
  const requests: Array<[string, unknown]> = [];
  const state = {
    sessionKey: SESSION,
    connected: true,
    hello: null,
    requestUpdate: vi.fn(),
    client: {
      request: vi.fn(async (method: string, params: Record<string, unknown>) => {
        requests.push([method, params]);
        if (method === "exec.approval.chat.get") {
          return { sessionKey: SESSION, allowAll };
        }
        if (method === "exec.approval.chat.set") {
          allowAll = params.allowAll === true;
          return { sessionKey: SESSION, allowAll };
        }
        throw new Error(`unexpected ${method}`);
      }),
    },
  } as unknown as ChatPageHost;
  return { state, requests };
}

describe("Allow all in this chat for exec approvals (fork)", () => {
  it("shows Ask for a chat without an ACP agent and switches it to Allow all and back", async () => {
    access.admin = true;
    const { state, requests } = createChat();
    expect(buildChatExecAllowAllToggle({ state, sessionKey: SESSION })).toBeUndefined();
    await refreshChatExecAllowAll(state, SESSION);
    const toggle = buildChatExecAllowAllToggle({ state, sessionKey: SESSION });
    expect(toggle).toMatchObject({ kind: "exec", mode: "ask", pending: false, disabled: false });
    expect(await toggle!.onSelect("allow-all")).toBe(true);
    expect(requests.at(-1)).toEqual([
      "exec.approval.chat.set",
      { sessionKey: SESSION, allowAll: true },
    ]);
    expect(buildChatExecAllowAllToggle({ state, sessionKey: SESSION })?.mode).toBe("allow-all");
    expect(await setChatExecAllowAll(state, false, SESSION)).toBe(true);
    expect(buildChatExecAllowAllToggle({ state, sessionKey: SESSION })?.mode).toBe("ask");
  });

  it("is read-only without operator admin and says why a switch fails", async () => {
    access.admin = false;
    const { state, requests } = createChat();
    await refreshChatExecAllowAll(state, SESSION);
    expect(buildChatExecAllowAllToggle({ state, sessionKey: SESSION })?.disabled).toBe(true);
    expect(await setChatExecAllowAll(state, true, SESSION)).toBe(false);
    expect(requests.map(([method]) => method)).toEqual(["exec.approval.chat.get"]);
    access.admin = true;
  });
});
