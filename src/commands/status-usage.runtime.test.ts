import { describe, expect, it, vi } from "vitest";
import type { UsageSummary } from "../infra/provider-usage.types.js";

const loadProviderUsageSummary = vi.hoisted(() => vi.fn<() => Promise<UsageSummary>>());
vi.mock("../infra/provider-usage.js", () => ({ loadProviderUsageSummary }));

import { addGatewayOnlyUsageProviders, resolveStatusUsageSummary } from "./status-usage.runtime.js";

const claude = { provider: "anthropic", displayName: "Claude", windows: [] };
const junie = {
  provider: "acp:junie",
  displayName: "Junie",
  windows: [],
  billing: [{ type: "balance", label: "Balance left", amount: 30.54, unit: "credits" }],
  usageOnly: true,
};
const local = { updatedAt: 1, providers: [claude] } as unknown as UsageSummary;
const gateway = {
  updatedAt: 2,
  providers: [{ ...claude, displayName: "Claude (gateway)" }, junie],
} as unknown as UsageSummary;

// Fork: `openclaw status --usage` lists what the Control UI sidebar shows; usage sources such as
// ACP agents live only in the Gateway process.
describe("status usage with the Gateway's usage sources", () => {
  it("adds only providers this process did not read", () => {
    expect(addGatewayOnlyUsageProviders(local, gateway).providers).toEqual([claude, junie]);
    expect(addGatewayOnlyUsageProviders(local, undefined)).toBe(local);
  });

  it("asks the Gateway only when it is reachable and survives its failure", async () => {
    loadProviderUsageSummary.mockResolvedValue(local);
    const fetchGatewayUsage = vi.fn(async () => gateway);
    const base = {
      config: {},
      gatewayProbeDeadlineMs: 10_000,
      agentDir: "/tmp/status-usage-agent",
      fetchGatewayUsage,
    };
    expect((await resolveStatusUsageSummary(base)).providers).toEqual([claude]);
    expect(fetchGatewayUsage).not.toHaveBeenCalled();
    const reachable = await resolveStatusUsageSummary({ ...base, gatewayReachable: true });
    expect(reachable.providers.map((provider) => provider.provider)).toEqual([
      "anthropic",
      "acp:junie",
    ]);
    fetchGatewayUsage.mockRejectedValueOnce(new Error("closed"));
    expect(
      (await resolveStatusUsageSummary({ ...base, gatewayReachable: true })).providers,
    ).toEqual([claude]);
  });
});
