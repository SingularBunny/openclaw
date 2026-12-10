/** F110: proxy can be turned off / re-applied at runtime without a Gateway restart. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getActiveManagedProxyHandle,
  reapplyManagedProxy,
  stopActiveManagedProxy,
} from "./proxy-lifecycle.js";

let savedProxyUrlEnv: string | undefined;

beforeEach(() => {
  // Keep the disabled/no-url paths network-free regardless of the ambient env.
  savedProxyUrlEnv = process.env.OPENCLAW_PROXY_URL;
  delete process.env.OPENCLAW_PROXY_URL;
});

afterEach(async () => {
  await stopActiveManagedProxy();
  if (savedProxyUrlEnv === undefined) {
    delete process.env.OPENCLAW_PROXY_URL;
  } else {
    process.env.OPENCLAW_PROXY_URL = savedProxyUrlEnv;
  }
});

describe("reapplyManagedProxy (F110: runtime proxy change without restart)", () => {
  it("turning proxy off at runtime clears the active handle and routing", async () => {
    const handle = await reapplyManagedProxy({ enabled: false, proxyUrl: "http://127.0.0.1:12334" });
    expect(handle).toBeNull();
    expect(getActiveManagedProxyHandle()).toBeNull();
  });

  it("re-applying an empty/undefined config leaves routing off", async () => {
    const handle = await reapplyManagedProxy(undefined);
    expect(handle).toBeNull();
    expect(getActiveManagedProxyHandle()).toBeNull();
  });

  it("stopActiveManagedProxy is a safe no-op when nothing is active", async () => {
    await expect(stopActiveManagedProxy()).resolves.toBeUndefined();
    expect(getActiveManagedProxyHandle()).toBeNull();
  });
});
