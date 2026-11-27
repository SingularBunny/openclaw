import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  resolveByConversationAsync: vi.fn(),
  readAcpSessionMetaAsync: vi.fn(),
}));
// mock-isolation: the binding store and ACP metadata are runtime state, not this resolver's logic.
vi.mock("../../infra/outbound/session-binding-service.js", () => ({
  getSessionBindingService: () => ({
    resolveByConversationAsync: mocks.resolveByConversationAsync,
  }),
}));
vi.mock("../../acp/runtime/session-meta.js", () => ({
  readAcpSessionMetaAsync: mocks.readAcpSessionMetaAsync,
}));

const { resolveBoundAcpSessionCwd } = await import("./session-bound-acp-cwd.js");

const cfg = {};
const chatKey = "agent:project:catalog-import:abc";

afterEach(() => {
  mocks.resolveByConversationAsync.mockReset();
  mocks.readAcpSessionMetaAsync.mockReset();
});

describe("resolveBoundAcpSessionCwd", () => {
  it("returns the cwd of the ACP session bound to the chat", async () => {
    mocks.resolveByConversationAsync.mockResolvedValue({
      targetSessionKey: "agent:project:acp:1234",
    });
    mocks.readAcpSessionMetaAsync.mockResolvedValue({ cwd: "/projects/project" });
    await expect(resolveBoundAcpSessionCwd({ cfg, sessionKey: chatKey })).resolves.toBe(
      "/projects/project",
    );
    expect(mocks.resolveByConversationAsync).toHaveBeenCalledWith({
      channel: "webchat",
      accountId: "default",
      conversationId: chatKey,
    });
    expect(mocks.readAcpSessionMetaAsync).toHaveBeenCalledWith({
      cfg,
      sessionKey: "agent:project:acp:1234",
    });
  });

  it("prefers the runtime cwd override", async () => {
    mocks.resolveByConversationAsync.mockResolvedValue({
      targetSessionKey: "agent:project:acp:1234",
    });
    mocks.readAcpSessionMetaAsync.mockResolvedValue({
      cwd: "/projects/project",
      runtimeOptions: { cwd: "/projects/other" },
    });
    await expect(resolveBoundAcpSessionCwd({ cfg, sessionKey: chatKey })).resolves.toBe(
      "/projects/other",
    );
  });

  it("is undefined for unbound chats, non-ACP bindings and lookup failures", async () => {
    mocks.resolveByConversationAsync.mockResolvedValueOnce(null);
    await expect(resolveBoundAcpSessionCwd({ cfg, sessionKey: chatKey })).resolves.toBeUndefined();
    mocks.resolveByConversationAsync.mockResolvedValueOnce({
      targetSessionKey: "agent:project:main",
    });
    await expect(resolveBoundAcpSessionCwd({ cfg, sessionKey: chatKey })).resolves.toBeUndefined();
    mocks.resolveByConversationAsync.mockRejectedValueOnce(new Error("store closed"));
    await expect(resolveBoundAcpSessionCwd({ cfg, sessionKey: chatKey })).resolves.toBeUndefined();
    expect(mocks.readAcpSessionMetaAsync).not.toHaveBeenCalled();
  });
});
