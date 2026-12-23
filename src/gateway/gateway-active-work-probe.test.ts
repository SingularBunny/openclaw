import { afterEach, describe, expect, it } from "vitest";
import { createGatewayActiveWorkSnapshot } from "../infra/gateway-active-work.js";
import {
  clearGatewayActiveWorkProbe,
  readGatewayActiveWorkProbe,
  registerGatewayActiveWorkProbe,
  summarizeGatewayActiveWorkProbe,
} from "./gateway-active-work-probe.js";

afterEach(() => clearGatewayActiveWorkProbe());

describe("summarizeGatewayActiveWorkProbe", () => {
  it("reports idle with zero counts when no inspectors report work", () => {
    const probe = summarizeGatewayActiveWorkProbe(createGatewayActiveWorkSnapshot());
    expect(probe.idle).toBe(true);
    expect(probe.totalActive).toBe(0);
    expect(probe.runningAgentTurns).toBe(0);
    expect(probe.pendingReplies).toBe(0);
  });

  it("takes running agent turns as the max of the overlapping registries", () => {
    const probe = summarizeGatewayActiveWorkProbe(
      createGatewayActiveWorkSnapshot({
        // One embedded turn is also an admitted agent run; the registries overlap.
        getAgentRuns: () => 2,
        getEmbeddedRuns: () => 1,
        getAcpRuns: () => 0,
        getChatRuns: () => 2,
        getPendingReplies: () => 1,
      }),
    );
    expect(probe.runningAgentTurns).toBe(2); // max(2,1,0,2), not the sum
    expect(probe.pendingReplies).toBe(1);
    expect(probe.idle).toBe(false);
    expect(probe.totalActive).toBeGreaterThan(0);
  });
});

describe("gateway active-work probe registry", () => {
  it("returns undefined before a source is registered", () => {
    expect(readGatewayActiveWorkProbe()).toBeUndefined();
  });

  it("reads live counts from the registered inspectors", () => {
    let running = 3;
    registerGatewayActiveWorkProbe({ getAgentRuns: () => running });
    expect(readGatewayActiveWorkProbe()?.runningAgentTurns).toBe(3);
    running = 0;
    // The source is read live, not snapshotted at registration time.
    expect(readGatewayActiveWorkProbe()?.runningAgentTurns).toBe(0);
    expect(readGatewayActiveWorkProbe()?.idle).toBe(true);
  });

  it("clears the registered source", () => {
    registerGatewayActiveWorkProbe({ getAgentRuns: () => 1 });
    clearGatewayActiveWorkProbe();
    expect(readGatewayActiveWorkProbe()).toBeUndefined();
  });
});
