import { beforeEach, describe, expect, it, vi } from "vitest";

const { resolveByConversationAsync } = vi.hoisted(() => ({
  resolveByConversationAsync: vi.fn(),
}));

vi.mock("openclaw/plugin-sdk/session-binding-runtime", () => ({
  getSessionBindingService: () => ({ resolveByConversationAsync }),
}));

import { readAdvertisedAcpModels, registerChatAcpModels } from "./chat-acp-models.js";

type Handler = (ctx: {
  params: Record<string, unknown>;
  respond: (ok: boolean, payload?: unknown, error?: unknown) => void;
}) => Promise<void>;

const TARGET = "agent:junie:acp:123";

function setup(runtimeStatus?: unknown) {
  const handlers = new Map<string, Handler>();
  const manager = {
    getSessionStatus: vi.fn(async (): Promise<unknown> => ({
      runtimeStatus,
      runtimeOptions: { model: "chosen-model" },
    })),
    peekLiveRuntimeStatus: vi.fn(async (): Promise<unknown> => undefined),
    setSessionConfigOption: vi.fn(async (params: { value: string }) => ({ model: params.value })),
  };
  const api = {
    registerGatewayMethod: (name: string, handler: Handler) => handlers.set(name, handler),
    runtime: { config: { current: () => ({ acp: {} }) } },
  };
  registerChatAcpModels(api as never, () => manager as never, 20);
  const call = async (name: string, params: Record<string, unknown>) => {
    const respond = vi.fn();
    await handlers.get(name)!({ params, respond });
    return respond.mock.calls[0] as [boolean, unknown, unknown];
  };
  return { manager, call };
}

function bind() {
  resolveByConversationAsync.mockImplementation(async ({ conversationId }) =>
    conversationId === "agent:main:main"
      ? { targetSessionKey: TARGET, metadata: { label: "junie" } }
      : null,
  );
}

describe("ACP agent models for the chat model picker", () => {
  beforeEach(() => {
    resolveByConversationAsync.mockReset();
  });

  it("reads advertised models by id and name, without duplicates", () => {
    expect(
      readAdvertisedAcpModels({
        models: {
          currentModelId: "b",
          availableModels: [{ modelId: "a", name: "Model A" }, { modelId: "b" }, { bogus: 1 }],
          availableModelIds: ["a", "c", 5],
        },
      }),
    ).toEqual({
      current: "b",
      models: [{ id: "a", name: "Model A" }, { id: "b" }, { id: "c" }],
    });
    expect(readAdvertisedAcpModels(undefined)).toEqual({ models: [] });
    expect(readAdvertisedAcpModels({ models: "x" })).toEqual({ models: [] });
  });

  it("lists the bound agent's models from its ACP session status", async () => {
    bind();
    const { manager, call } = setup({
      models: { currentModelId: "m2", availableModels: [{ modelId: "m1" }, { modelId: "m2" }] },
    });
    const [ok, payload] = await call("acpx.chat.models.get", { sessionKey: "agent:main:main" });
    expect(ok).toBe(true);
    expect(payload).toMatchObject({
      binding: { agent: "junie", targetSessionKey: TARGET },
      models: { agent: "junie", current: "m2", models: [{ id: "m1" }, { id: "m2" }] },
    });
    expect(manager.getSessionStatus).toHaveBeenCalledWith(
      expect.objectContaining({ sessionKey: TARGET }),
    );
  });

  // A running turn holds the ACP session until it ends; the queued status read waited minutes.
  it("answers from the live runtime while a turn holds the session, without the queued read", async () => {
    bind();
    const { manager, call } = setup();
    manager.getSessionStatus.mockImplementation(() => new Promise(() => {}));
    const advertised = Array.from({ length: 27 }, (_, index) => ({ modelId: `m${index}` }));
    manager.peekLiveRuntimeStatus.mockResolvedValue({
      models: { currentModelId: "m3", availableModels: advertised },
    });
    const [ok, payload] = await call("acpx.chat.models.get", { sessionKey: "agent:main:main" });
    expect(ok).toBe(true);
    expect((payload as { models: { models: unknown[] } }).models.models).toHaveLength(27);
    expect(payload).toMatchObject({ models: { current: "m3" } });
    expect(payload).not.toHaveProperty("models.stale");
    expect(manager.getSessionStatus).not.toHaveBeenCalled();
  });

  it("serves the last list as stale while the queued read waits, then the fresh one", async () => {
    bind();
    const { manager, call } = setup({
      models: { currentModelId: "m1", availableModels: [{ modelId: "m1" }, { modelId: "m2" }] },
    });
    await call("acpx.chat.models.get", { sessionKey: "agent:main:main" });
    let finish: (value: unknown) => void = () => {};
    manager.getSessionStatus.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const [ok, payload] = await call("acpx.chat.models.get", { sessionKey: "agent:main:main" });
    expect(ok).toBe(true);
    expect(payload).toMatchObject({
      models: { current: "m1", models: [{ id: "m1" }, { id: "m2" }], stale: true },
    });
    finish({
      runtimeStatus: { models: { currentModelId: "m2", availableModelIds: ["m1", "m2", "m3"] } },
    });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    manager.getSessionStatus.mockImplementation(() => new Promise(() => {}));
    const [, later] = await call("acpx.chat.models.get", { sessionKey: "agent:main:main" });
    expect(later).toMatchObject({
      models: { current: "m2", models: [{ id: "m1" }, { id: "m2" }, { id: "m3" }], stale: true },
    });
  });

  it("keeps the live peek inside the wait, so a stuck peek still answers from the last list", async () => {
    bind();
    const { manager, call } = setup({
      models: { currentModelId: "m1", availableModels: [{ modelId: "m1" }, { modelId: "m2" }] },
    });
    await call("acpx.chat.models.get", { sessionKey: "agent:main:main" });
    manager.peekLiveRuntimeStatus.mockImplementation(() => new Promise(() => {}));
    manager.getSessionStatus.mockImplementation(() => new Promise(() => {}));
    const started = Date.now();
    const [ok, payload] = await call("acpx.chat.models.get", { sessionKey: "agent:main:main" });
    expect(ok).toBe(true);
    expect(payload).toMatchObject({
      models: { current: "m1", models: [{ id: "m1" }, { id: "m2" }], stale: true },
    });
    // One wait for both reads (20 ms in this setup), not one each or forever.
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("treats a peek that throws at once as no live record", async () => {
    bind();
    const { manager, call } = setup({
      models: { currentModelId: "m1", availableModels: [{ modelId: "m1" }] },
    });
    manager.peekLiveRuntimeStatus.mockImplementation(() => {
      throw new Error("no live runtime");
    });
    const [ok, payload] = await call("acpx.chat.models.get", { sessionKey: "agent:main:main" });
    expect(ok).toBe(true);
    expect(payload).toMatchObject({ models: { current: "m1", models: [{ id: "m1" }] } });
  });

  it("falls back to the chosen runtime model and reports no list when none is advertised", async () => {
    bind();
    const { call } = setup(undefined);
    const [, payload] = await call("acpx.chat.models.get", { sessionKey: "agent:main:main" });
    expect(payload).toMatchObject({ models: { current: "chosen-model", models: [] } });
  });

  it("answers no models for an unbound chat without touching the ACP manager", async () => {
    resolveByConversationAsync.mockResolvedValue(null);
    const { manager, call } = setup();
    const [ok, payload] = await call("acpx.chat.models.get", { sessionKey: "agent:main:main" });
    expect([ok, payload]).toEqual([true, { binding: null, models: null }]);
    expect(manager.getSessionStatus).not.toHaveBeenCalled();
  });

  it("sets the model on the bound ACP session as /acp model does", async () => {
    bind();
    const { manager, call } = setup();
    const [ok, payload] = await call("acpx.chat.models.set", {
      sessionKey: "agent:main:main",
      model: "m1",
    });
    expect([ok, payload]).toEqual([true, { agent: "junie", model: "m1" }]);
    expect(manager.setSessionConfigOption).toHaveBeenCalledWith(
      expect.objectContaining({ sessionKey: TARGET, key: "model", value: "m1" }),
    );
  });

  it("refuses bad parameters and an unbound chat", async () => {
    resolveByConversationAsync.mockResolvedValue(null);
    const { call } = setup();
    expect((await call("acpx.chat.models.get", {}))[0]).toBe(false);
    expect((await call("acpx.chat.models.get", { sessionKey: "x", extra: 1 }))[0]).toBe(false);
    expect((await call("acpx.chat.models.set", { sessionKey: "agent:main:main" }))[0]).toBe(false);
    expect(
      (await call("acpx.chat.models.set", { sessionKey: "agent:main:main", model: "m1" }))[0],
    ).toBe(false);
  });
});
