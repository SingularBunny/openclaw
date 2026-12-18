import { describe, it, expect } from "vitest";
import { buildExplicitSessionBindInput } from "./commands-session-bind.js";
import type { ConversationRef } from "../../infra/outbound/session-binding.types.js";

const conversation: ConversationRef = {
  channel: "telegram",
  accountId: "default",
  conversationId: "111222333",
};

const base = { conversation, senderId: "111222333", agentId: "demo" };

describe("buildExplicitSessionBindInput", () => {
  it("disabled flag → error, no binding built", () => {
    const r = buildExplicitSessionBindInput({
      ...base, enabled: false, targetSessionKey: "agent:demo:cron:abc",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/allowExplicitSessionBind/);
  });

  it("empty key → usage error", () => {
    const r = buildExplicitSessionBindInput({ ...base, enabled: true, targetSessionKey: "   " });
    expect(r.ok).toBe(false);
  });

  it("ephemeral cron :run: key → rejected (protects automation lifecycle)", () => {
    const r = buildExplicitSessionBindInput({
      ...base, enabled: true, targetSessionKey: "agent:demo:cron:abc:run:xyz",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/run/i);
  });

  it("existing stable key (incl. cron root) → builds input with explicitUserBound", () => {
    const r = buildExplicitSessionBindInput({
      ...base, enabled: true, targetSessionKey: "agent:demo:cron:ce18c1ed",
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.input.targetSessionKey).toBe("agent:demo:cron:ce18c1ed");
      expect(r.input.targetKind).toBe("session");
      expect(r.input.placement).toBe("current");
      expect(r.input.conversation).toEqual(conversation);
      expect(r.input.metadata?.explicitUserBound).toBe(true);
      expect(r.input.metadata?.boundBy).toBe("111222333");
      expect(r.input.metadata?.agentId).toBe("demo");
    }
  });

  it("trims the key and falls back boundBy to 'unknown' when senderId empty", () => {
    const r = buildExplicitSessionBindInput({
      ...base, senderId: "", enabled: true, targetSessionKey: "  agent:main:main  ",
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.input.targetSessionKey).toBe("agent:main:main");
      expect(r.input.metadata?.boundBy).toBe("unknown");
    }
  });
});
