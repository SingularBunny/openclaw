import { describe, expect, it } from "vitest";
import type { GatewaySessionRow } from "../../../api/types.ts";
import { mountSolid } from "../../../test-helpers/mount-solid.ts";
import { ComposerStatusLine } from "./chat-composer-status-line.tsx";

const session = {
  key: "agent:main:main",
  kind: "direct",
  updatedAt: 1,
  model: "claude-opus-4-6",
  modelProvider: "claude-cli",
  totalTokens: 50_000,
  contextTokens: 200_000,
} as GatewaySessionRow;

describe("ComposerStatusLine with an answering ACP agent (F98)", () => {
  it("shows the agent and its model instead of the session model and context", () => {
    const view = mountSolid(() => (
      <ComposerStatusLine session={session} answeringAgent={{ label: "Agent X", model: "M2" }} />
    ));
    const line = view.container.querySelector("[data-chat-status-line]");
    expect(line?.querySelector("[data-chat-status-agent]")?.textContent).toBe("Agent X · M2");
    expect(line?.textContent).not.toContain("claude-opus-4-6");
    expect(line?.textContent).not.toContain("ctx");
  });

  it("shows the session model and context without an agent", () => {
    const view = mountSolid(() => <ComposerStatusLine session={session} />);
    const line = view.container.querySelector("[data-chat-status-line]");
    expect(line?.querySelector("[data-chat-status-agent]")).toBeNull();
    expect(line?.textContent).toContain("claude-opus-4-6");
    expect(line?.textContent).toContain("ctx 25%");
  });
});
