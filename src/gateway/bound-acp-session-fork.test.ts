import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionBindingRecord } from "../infra/outbound/session-binding.types.js";
import { boundAcpSessionTesting, readBoundAcpSessionChatKey } from "./bound-acp-session-fork.js";

const ACP_KEY = "agent:main:acp:8ebf53d1-f81c-4bb3-b066-6926f1b00a7f";
const CHAT_KEY = "agent:main:dashboard:5b87b8d3adee440ebefb4c3d7f525a56";

function binding(overrides: Partial<SessionBindingRecord> = {}): SessionBindingRecord {
  return {
    bindingId: "generic:webchat␟default␟" + CHAT_KEY,
    targetSessionKey: ACP_KEY,
    targetKind: "session",
    conversation: { channel: "webchat", accountId: "default", conversationId: CHAT_KEY },
    status: "active",
    boundAt: 1,
    ...overrides,
  };
}

function lookupReturning(records: SessionBindingRecord[]) {
  return vi.fn(async (keys: readonly string[]) => new Map(keys.map((key) => [key, records])));
}

function receipt(
  sessionKeys: string[],
  facts: Array<[string, { kind: "postimage"; value: SessionBindingRecord } | { kind: "absent" }]>,
) {
  return {
    sessionKeys,
    receipt: {
      version: 1 as const,
      operationId: "op",
      source: { identity: "state", incarnation: "i" },
      domain: "current-conversation-bindings",
      facts: new Map(facts),
    },
  };
}

afterEach(() => {
  boundAcpSessionTesting.reset();
});

describe("readBoundAcpSessionChatKey (F109)", () => {
  it("ignores sessions that are not ACP sessions", async () => {
    const lookup = lookupReturning([binding()]);
    boundAcpSessionTesting.reset({ lookup });
    expect(readBoundAcpSessionChatKey(CHAT_KEY)).toBeUndefined();
    expect(readBoundAcpSessionChatKey(undefined)).toBeUndefined();
    await boundAcpSessionTesting.settle();
    expect(lookup).not.toHaveBeenCalled();
  });

  it("looks the binding up once and then names the chat the ACP session is bound to", async () => {
    const lookup = lookupReturning([binding()]);
    boundAcpSessionTesting.reset({ lookup });
    expect(readBoundAcpSessionChatKey(ACP_KEY)).toBeUndefined();
    expect(readBoundAcpSessionChatKey(ACP_KEY)).toBeUndefined();
    await boundAcpSessionTesting.settle();
    expect(readBoundAcpSessionChatKey(ACP_KEY)).toBe(CHAT_KEY);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("leaves unbound, ended and non-chat bindings unmarked", async () => {
    for (const records of [
      [],
      [binding({ status: "ended" })],
      [
        binding({
          conversation: { channel: "telegram", accountId: "default", conversationId: "42" },
        }),
      ],
    ]) {
      boundAcpSessionTesting.reset({ lookup: lookupReturning(records) });
      readBoundAcpSessionChatKey(ACP_KEY);
      await boundAcpSessionTesting.settle();
      expect(readBoundAcpSessionChatKey(ACP_KEY)).toBeUndefined();
    }
  });

  it("follows committed binding changes without another lookup", async () => {
    const lookup = lookupReturning([]);
    boundAcpSessionTesting.reset({ lookup });
    readBoundAcpSessionChatKey(ACP_KEY);
    await boundAcpSessionTesting.settle();
    expect(readBoundAcpSessionChatKey(ACP_KEY)).toBeUndefined();

    // `/acp spawn junie --bind here` commits the chat binding.
    boundAcpSessionTesting.applyBindingFactChange(
      receipt(
        [ACP_KEY],
        [["webchat:default:" + CHAT_KEY, { kind: "postimage", value: binding() }]],
      ),
    );
    expect(readBoundAcpSessionChatKey(ACP_KEY)).toBe(CHAT_KEY);

    // "Return to <model>" (`/acp close`) removes it; the next read asks again.
    boundAcpSessionTesting.applyBindingFactChange(
      receipt([ACP_KEY], [["webchat:default:" + CHAT_KEY, { kind: "absent" }]]),
    );
    expect(readBoundAcpSessionChatKey(ACP_KEY)).toBeUndefined();
    await boundAcpSessionTesting.settle();
    expect(readBoundAcpSessionChatKey(ACP_KEY)).toBeUndefined();
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it("keeps the chat of a closed session from its entry, also for reads without the entry", async () => {
    boundAcpSessionTesting.reset({ lookup: lookupReturning([]) });
    expect(readBoundAcpSessionChatKey(ACP_KEY, {})).toBeUndefined();
    expect(readBoundAcpSessionChatKey(ACP_KEY, { closedAcpChatKey: CHAT_KEY })).toBe(CHAT_KEY);
    await boundAcpSessionTesting.settle();
    expect(readBoundAcpSessionChatKey(ACP_KEY)).toBe(CHAT_KEY);
    // A session that carries no such mark (unbound, standalone) keeps its row.
    expect(readBoundAcpSessionChatKey(ACP_KEY, {})).toBeUndefined();
    expect(readBoundAcpSessionChatKey(CHAT_KEY, { closedAcpChatKey: CHAT_KEY })).toBeUndefined();
  });

  it("does not let a lookup started before a binding change overwrite it", async () => {
    let resolveLookup: (value: Map<string, SessionBindingRecord[]>) => void = () => {};
    const lookup = vi.fn(
      () =>
        new Promise<Map<string, SessionBindingRecord[]>>((resolve) => {
          resolveLookup = resolve;
        }),
    );
    boundAcpSessionTesting.reset({ lookup });
    readBoundAcpSessionChatKey(ACP_KEY);
    boundAcpSessionTesting.applyBindingFactChange(
      receipt(
        [ACP_KEY],
        [["webchat:default:" + CHAT_KEY, { kind: "postimage", value: binding() }]],
      ),
    );
    resolveLookup(new Map([[ACP_KEY, []]]));
    await boundAcpSessionTesting.settle();
    expect(readBoundAcpSessionChatKey(ACP_KEY)).toBe(CHAT_KEY);
  });

  it("asks again after the cached answer gets old", async () => {
    let clock = 1_000;
    const lookup = lookupReturning([]);
    boundAcpSessionTesting.reset({ lookup, now: () => clock });
    readBoundAcpSessionChatKey(ACP_KEY);
    await boundAcpSessionTesting.settle();
    clock += 60_000;
    readBoundAcpSessionChatKey(ACP_KEY);
    await boundAcpSessionTesting.settle();
    expect(lookup).toHaveBeenCalledTimes(2);
  });
});
