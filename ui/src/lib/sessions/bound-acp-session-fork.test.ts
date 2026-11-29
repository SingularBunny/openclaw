// @vitest-environment node
import { describe, expect, it } from "vitest";
import { isChatBoundAcpSessionRow } from "./bound-acp-session-fork.ts";

describe("isChatBoundAcpSessionRow (F109)", () => {
  const acpKey = "agent:main:acp:8ebf53d1-f81c-4bb3-b066-6926f1b00a7f";
  const chatKey = "agent:main:dashboard:5b87b8d3adee440ebefb4c3d7f525a56";

  it("is true only for ACP sessions the Gateway marks as bound to a chat", () => {
    expect(isChatBoundAcpSessionRow({ key: acpKey, boundToSessionKey: chatKey })).toBe(true);
    expect(isChatBoundAcpSessionRow({ key: acpKey })).toBe(false);
    expect(isChatBoundAcpSessionRow({ key: acpKey, boundToSessionKey: null })).toBe(false);
    expect(isChatBoundAcpSessionRow({ key: acpKey, boundToSessionKey: " " })).toBe(false);
    expect(isChatBoundAcpSessionRow({ key: chatKey, boundToSessionKey: chatKey })).toBe(false);
  });
});
