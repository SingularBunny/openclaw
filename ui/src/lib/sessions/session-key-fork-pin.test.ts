import { expect, it } from "vitest";
import { isPinnableUiSessionRow } from "./session-key.ts";

// Fork: a chat forked from another chat can be pinned right away; other child chats still cannot.
const source = "agent:main:dashboard:source";
const forkSource = { sessionKey: source, sessionId: "s-1" };
it.each([
  [{ key: "agent:main:dashboard:fork", parentSessionKey: source, forkSource }, true],
  [{ key: "agent:main:dashboard:fork", parentSessionKey: source, forkedFromParent: true }, true],
  [{ key: "agent:main:dashboard:child", parentSessionKey: source }, false],
  [
    { key: "agent:main:dashboard:fork", parentSessionKey: source, forkSource, spawnedBy: source },
    false,
  ],
  [{ key: "agent:main:subagent:fork", parentSessionKey: source, forkSource }, false],
])("pin eligibility of a forked chat: %j", (row, expected) => {
  expect(isPinnableUiSessionRow(row)).toBe(expected);
});
