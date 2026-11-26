import { describe, expect, it, vi } from "vitest";
import {
  EXEC_CHAT_ALLOW_ALL_RESOLVER,
  allowExecInChatIfOn,
  createExecChatAllowAllHandlers,
  createExecChatAllowAllStore,
  execChatAllowAll,
} from "./exec-approval-chat-allow-all.js";
import { createExecApprovalFixture, requestExecApproval } from "./exec-approval.test-support.js";

function memoryStore() {
  const rows = new Map<string, unknown>();
  const opened = vi.fn();
  return {
    rows,
    opened,
    open: () => {
      opened();
      return {
        lookup: async (key: string) => rows.get(key) as { at: number } | undefined,
        register: async (key: string, value: { at: number }) => {
          rows.set(key, value);
        },
        delete: async (key: string) => rows.delete(key),
      } as never;
    },
  };
}

const SESSION = "agent:main:main";

describe("exec approvals: Allow all in this chat (fork)", () => {
  it("approves once, without a card, only for a chat that allows all", async () => {
    const backing = memoryStore();
    const store = createExecChatAllowAllStore(backing.open);
    const manager = { resolve: vi.fn(async () => true) };
    const record = { id: "a1", request: { sessionKey: SESSION, ask: "on-miss" } };

    expect(await allowExecInChatIfOn({ manager, record, automation: false, store })).toBe(false);
    expect(manager.resolve).not.toHaveBeenCalled();

    await store.set(SESSION, true);
    expect(await allowExecInChatIfOn({ manager, record, automation: false, store })).toBe(true);
    expect(manager.resolve).toHaveBeenCalledWith("a1", "allow-once", EXEC_CHAT_ALLOW_ALL_RESOLVER);

    // Automation still asks; so do other chats and requests without a chat.
    manager.resolve.mockClear();
    expect(await allowExecInChatIfOn({ manager, record, automation: true, store })).toBe(false);
    const other = { id: "a2", request: { sessionKey: "agent:main:other" } };
    expect(await allowExecInChatIfOn({ manager, record: other, automation: false, store })).toBe(
      false,
    );
    const noChat = { id: "a3", request: {} };
    expect(await allowExecInChatIfOn({ manager, record: noChat, automation: false, store })).toBe(
      false,
    );
    expect(manager.resolve).not.toHaveBeenCalled();
  });

  it("keeps the switch in the store, so a new Gateway reads it back", async () => {
    const backing = memoryStore();
    await createExecChatAllowAllStore(backing.open).set(SESSION, true);
    const restarted = createExecChatAllowAllStore(backing.open);
    expect(await restarted.get(SESSION)).toBe(true);
    await restarted.set(SESSION, false);
    expect(await createExecChatAllowAllStore(backing.open).get(SESSION)).toBe(false);
  });

  it("asks when the switch cannot be read", async () => {
    const manager = { resolve: vi.fn(async () => true) };
    const store = {
      get: async () => {
        throw new Error("store down");
      },
      set: async () => {},
    };
    const record = { id: "a1", request: { sessionKey: SESSION } };
    expect(await allowExecInChatIfOn({ manager, record, automation: false, store })).toBe(false);
  });

  it("reads and sets the switch per chat through gateway methods", async () => {
    const backing = memoryStore();
    const handlers = createExecChatAllowAllHandlers(createExecChatAllowAllStore(backing.open));
    const context = {
      getRuntimeConfig: () => ({}),
      logGateway: { info: vi.fn(), warn: vi.fn() },
    };
    const call = async (method: string, params: Record<string, unknown>) => {
      const respond = vi.fn();
      await handlers[method]!({ params, respond, context } as never);
      return respond.mock.calls[0];
    };
    expect(await call("exec.approval.chat.get", { sessionKey: SESSION })).toEqual([
      true,
      { sessionKey: SESSION, allowAll: false },
    ]);
    expect(await call("exec.approval.chat.set", { sessionKey: SESSION, allowAll: true })).toEqual([
      true,
      { sessionKey: SESSION, allowAll: true },
    ]);
    expect(await call("exec.approval.chat.get", { sessionKey: SESSION })).toEqual([
      true,
      { sessionKey: SESSION, allowAll: true },
    ]);
    const invalid = await call("exec.approval.chat.set", { sessionKey: SESSION });
    expect(invalid?.[0]).toBe(false);
  });

  it("answers a chat's exec.approval.request at once and delivers no card", async (testContext) => {
    const fixture = await createExecApprovalFixture(testContext, { preparePersistence: false });
    return await fixture.run(async () => {
      const { handlers, broadcasts, respond, context } = fixture;
      const get = vi
        .spyOn(execChatAllowAll, "get")
        .mockImplementation(async (key) => key === SESSION);
      try {
        await requestExecApproval({
          handlers,
          respond,
          context,
          params: {
            host: "gateway",
            command: "echo ok",
            commandArgv: ["echo", "ok"],
            systemRunPlan: undefined,
            nodeId: undefined,
            sessionKey: SESSION,
            agentId: "main",
          },
        });
        expect(get).toHaveBeenCalledWith(SESSION);
        expect(respond.mock.calls.at(-1)?.[0]).toBe(true);
        expect(respond.mock.calls.at(-1)?.[1]).toMatchObject({ decision: "allow-once" });
        expect(broadcasts.map((entry) => entry.event)).not.toContain("exec.approval.requested");
      } finally {
        get.mockRestore();
      }
    });
  });
});
