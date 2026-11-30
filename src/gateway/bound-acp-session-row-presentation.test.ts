import { afterEach, expect, it } from "vitest";
import type { SessionBindingRecord } from "../infra/outbound/session-binding.types.js";
import { withOpenClawTestState } from "../test-utils/openclaw-test-state.js";
import { boundAcpSessionTesting } from "./bound-acp-session-fork.js";
import { buildGatewaySessionSnapshot } from "./session-event-payload.js";
import { prepareSessionRowPublication } from "./session-row-presentation.js";
import {
  createTestProjection,
  seedRow,
} from "./session-row-projection.read-fixture.test-support.js";

// Fork (F109): Gateway rows of an ACP session bound to a chat name that chat.
const ACP_KEY = "agent:main:acp:8ebf53d1-f81c-4bb3-b066-6926f1b00a7f";
const STANDALONE_ACP_KEY = "agent:main:acp:0f6e0d43-7f39-4c55-9a4c-2c1d1d0e5c11";
const CHAT_KEY = "agent:main:dashboard:5b87b8d3adee440ebefb4c3d7f525a56";

function chatBinding(status: SessionBindingRecord["status"] = "active"): SessionBindingRecord {
  return {
    bindingId: `generic:${CHAT_KEY}`,
    targetSessionKey: ACP_KEY,
    targetKind: "session",
    conversation: { channel: "webchat", accountId: "default", conversationId: CHAT_KEY },
    status,
    boundAt: 1,
  };
}

function bindingChange(
  fact: { kind: "postimage"; value: SessionBindingRecord } | { kind: "absent" },
) {
  return {
    sessionKeys: [ACP_KEY],
    receipt: {
      version: 1 as const,
      operationId: "op",
      source: { identity: "state", incarnation: "i" },
      domain: "current-conversation-bindings",
      facts: new Map([[`webchat:default:${CHAT_KEY}`, fact]]),
    },
  };
}

afterEach(() => boundAcpSessionTesting.reset());

it("marks sidebar rows of a chat-bound ACP session and clears the mark when the chat returns", async () => {
  await withOpenClawTestState({ scenario: "minimal" }, async () => {
    boundAcpSessionTesting.reset({ lookup: async (keys) => new Map(keys.map((key) => [key, []])) });
    for (const key of [ACP_KEY, STANDALONE_ACP_KEY, CHAT_KEY]) {
      seedRow(key, { sessionId: key, updatedAt: 1 });
    }
    using projection = await createTestProjection({ cfg: {}, modelCatalog: [] });
    await projection.ensureMaterialized();
    const read = (key: string) =>
      prepareSessionRowPublication(projection, Date.now())()
        .getPresentation()
        .snapshot({ agentId: "main", key }, { rowMode: "sidebar" }).row!;

    expect(read(ACP_KEY).boundToSessionKey).toBeUndefined();
    await boundAcpSessionTesting.settle();

    // `/acp spawn <agent> --bind here`: the binding changes without a session row write.
    boundAcpSessionTesting.applyBindingFactChange(
      bindingChange({ kind: "postimage", value: chatBinding() }),
    );
    expect(read(ACP_KEY).boundToSessionKey).toBe(CHAT_KEY);
    expect(read(STANDALONE_ACP_KEY).boundToSessionKey).toBeUndefined();
    expect(read(CHAT_KEY).boundToSessionKey).toBeUndefined();

    // "Return to <model>" (`/acp close`).
    boundAcpSessionTesting.applyBindingFactChange(bindingChange({ kind: "absent" }));
    read(ACP_KEY);
    await boundAcpSessionTesting.settle();
    expect(read(ACP_KEY).boundToSessionKey).toBeUndefined();
  });
});

it("keeps the mark on a closed session's row and in its change events", async () => {
  await withOpenClawTestState({ scenario: "minimal" }, async () => {
    boundAcpSessionTesting.reset({ lookup: async (keys) => new Map(keys.map((key) => [key, []])) });
    seedRow(ACP_KEY, { sessionId: ACP_KEY, updatedAt: 1, closedAcpChatKey: CHAT_KEY });
    using projection = await createTestProjection({ cfg: {}, modelCatalog: [] });
    await projection.ensureMaterialized();
    const row = prepareSessionRowPublication(projection, Date.now())()
      .getPresentation()
      .snapshot({ agentId: "main", key: ACP_KEY }, { rowMode: "sidebar" }).row!;
    expect(row.boundToSessionKey).toBe(CHAT_KEY);
    await boundAcpSessionTesting.settle();
    expect(buildGatewaySessionSnapshot({ sessionRow: row })).toMatchObject({
      boundToSessionKey: CHAT_KEY,
    });
  });
});

it("carries the bound chat in session change events of ACP sessions only", () => {
  boundAcpSessionTesting.reset({ lookup: async (keys) => new Map(keys.map((key) => [key, []])) });
  boundAcpSessionTesting.applyBindingFactChange(
    bindingChange({ kind: "postimage", value: chatBinding() }),
  );
  const event = (key: string) =>
    buildGatewaySessionSnapshot({ sessionRow: { key, kind: "direct", updatedAt: 1 } });
  expect(event(ACP_KEY)).toMatchObject({ boundToSessionKey: CHAT_KEY });
  expect(event(STANDALONE_ACP_KEY)).toMatchObject({ boundToSessionKey: null });
  expect(event(CHAT_KEY)).not.toHaveProperty("boundToSessionKey");
});
