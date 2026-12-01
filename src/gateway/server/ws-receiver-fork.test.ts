import { describe, expect, it } from "vitest";
import type { WebSocket } from "ws";
import { resolveChatAttachmentFrameBudgetBytes } from "../../shared/chat-attachment-frame-budget.js";
import { resolveChatAttachmentPolicy } from "../chat-attachment-policy.js";
import { MAX_OPERATOR_PAYLOAD_BYTES, MAX_PAYLOAD_BYTES } from "../payload-limits.js";
import { prepareGatewayReceiverHandoff } from "./ws-receiver.js";

const MB = 1024 * 1024;

function limitAfterHandoff(role: "operator" | "node"): number {
  const receiver = { _maxPayload: 1, _allowSynchronousEvents: false };
  const handoff = prepareGatewayReceiverHandoff(
    { _receiver: receiver } as unknown as WebSocket,
    role,
  );
  if (!handoff.ok) {
    throw new Error("handoff refused");
  }
  handoff.value();
  return receiver["_maxPayload"];
}

describe("operator frame limit", () => {
  it("takes twenty phone photos in one message, from an operator only", () => {
    expect(limitAfterHandoff("operator")).toBe(MAX_OPERATOR_PAYLOAD_BYTES);
    expect(limitAfterHandoff("node")).toBe(MAX_PAYLOAD_BYTES);
    expect(resolveChatAttachmentFrameBudgetBytes(MAX_OPERATOR_PAYLOAD_BYTES)).toBeGreaterThan(
      20 * 5.2 * MB,
    );
  });

  it("advertises the configured size of one file up to the batch budget", () => {
    expect(resolveChatAttachmentPolicy({}).maxBytes).toBe(20 * MB);
  });
});
