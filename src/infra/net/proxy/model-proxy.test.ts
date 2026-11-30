import { afterEach, describe, expect, it, vi } from "vitest";

const logWarn = vi.hoisted(() => vi.fn());
vi.mock("../../../logger.js", () => ({ logInfo: vi.fn(), logWarn }));

import { hasForkFeature } from "../../fork-features.js";
import { resolveEnvNodeProxyUrlForTarget } from "../node-proxy-agent.js";
import { shouldUseEnvHttpProxyForUrl } from "../proxy-env.js";
import {
  getModelProxyDecision,
  modelProxyIdentity,
  runDetachedKeepingModelProxy,
  withModelProxyDecision,
} from "./model-proxy-context.js";
import {
  hasModelProxyProvider,
  parseModelProxy,
  resolveModelProxyDecision,
  runWithModelProxy,
} from "./model-proxy.js";
import { resolveManagedProxyRouteForUrl } from "./proxy-routes.js";

const MANAGED = "http://127.0.0.1:7000";
const env = (rules: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  OPENCLAW_PROXY_ACTIVE: "1",
  HTTP_PROXY: MANAGED,
  HTTPS_PROXY: MANAGED,
  OPENCLAW_MODEL_PROXY: rules,
  ...extra,
});
const decide = (rules: string, provider: string, modelId: string) =>
  resolveModelProxyDecision({ provider, modelId }, env(rules));

afterEach(() => logWarn.mockClear());

describe("OPENCLAW_MODEL_PROXY", () => {
  it("registers its fork feature", () => {
    expect(hasForkFeature("model-proxy")).toBe(true);
  });

  it("matches exact refs over the provider default, case-insensitively", () => {
    const rules = "openrouter/Vendor/Big:free=direct; openrouter/*=http://u:p=w@h:1 ;p/a=b=proxy";
    expect(decide(rules, "OpenRouter", "vendor/big:FREE")).toEqual({ kind: "direct" });
    expect(decide(rules, "openrouter", "vendor/big")).toEqual({
      kind: "url",
      url: "http://u:p=w@h:1",
    });
    expect(decide(rules, "p", "a=b")).toEqual({ kind: "proxy" });
    expect(decide(rules, "other", "x")).toBeUndefined();
  });

  it("is off with the managed proxy off and treats its URL as proxy", () => {
    expect(
      resolveModelProxyDecision(
        { provider: "p", modelId: "m" },
        { OPENCLAW_MODEL_PROXY: "p/m=http://h:1" },
      ),
    ).toBeUndefined();
    expect(decide(`p/m=${MANAGED}/`, "p", "m")).toEqual({ kind: "proxy" });
  });

  it("prefers any exact name of a model over any provider default", () => {
    expect(
      resolveModelProxyDecision(
        [
          { provider: "claude-cli", modelId: "opus" },
          { provider: "anthropic", modelId: "claude-opus" },
        ],
        env("claude-cli/*=direct;anthropic/claude-opus=http://h:1"),
      ),
    ).toEqual({ kind: "url", url: "http://h:1" });
  });

  it("never turns a broken rule into a direct connection and never logs its value", () => {
    const rules = "p/a=socks5://u:topsecret@h:1;p/b=direct;p/b=http://h:1;nonsense;p/c=direct";
    const base = env(rules, { OPENCLAW_PROXY_ROUTES: "*=direct" });
    for (const modelId of ["a", "b"]) {
      expect(resolveModelProxyDecision({ provider: "p", modelId }, base)).toEqual({
        kind: "proxy",
      });
    }
    expect(resolveModelProxyDecision({ provider: "p", modelId: "c" }, base)).toEqual({
      kind: "direct",
    });
    expect(parseModelProxy(rules).errors).toHaveLength(3);
    const logged = JSON.stringify(logWarn.mock.calls);
    expect(logged).toContain("OPENCLAW_MODEL_PROXY");
    expect(logged).not.toContain("topsecret");
  });

  it("beats host rules in its async context, never for loopback", async () => {
    const e = env("", { OPENCLAW_PROXY_ROUTES: "example.test=direct;*=proxy" });
    const route = (url: string) => resolveManagedProxyRouteForUrl(url, e);
    const url = { kind: "url", url: "http://h:1" } as const;
    expect(route("https://example.test/")).toEqual({ kind: "direct" });
    await withModelProxyDecision(url, async () => {
      await Promise.resolve();
      expect(route("https://example.test/")).toEqual(url);
      expect(route("http://127.0.0.1:8080/")).toBeUndefined();
      expect(route("http://localhost/")).toBeUndefined();
      expect(resolveEnvNodeProxyUrlForTarget("wss://example.test/s", e)?.href).toBe("http://h:1/");
      // A nested model without a rule (fallback) does not inherit the outer model's proxy.
      withModelProxyDecision(undefined, () =>
        expect(route("https://example.test/")).toEqual({ kind: "direct" }),
      );
    });
    withModelProxyDecision({ kind: "proxy" }, () =>
      expect(shouldUseEnvHttpProxyForUrl("https://example.test/", e)).toBe(true),
    );
    withModelProxyDecision({ kind: "direct" }, () =>
      expect(shouldUseEnvHttpProxyForUrl("https://other.test/", e)).toBe(false),
    );
    expect(getModelProxyDecision()).toBeUndefined();
  });

  it("keeps the decision on detached connects and hashes it for reuse keys", () => {
    const url = { kind: "url", url: "http://u:secret@h:1" } as const;
    withModelProxyDecision(url, () =>
      runDetachedKeepingModelProxy(() => expect(getModelProxyDecision()).toEqual(url)),
    );
    expect(modelProxyIdentity(url)).toMatch(/^[0-9a-f]{64}$/);
    expect(modelProxyIdentity(url)).not.toBe(
      modelProxyIdentity({ kind: "url", url: "http://h:1" }),
    );
    expect(modelProxyIdentity(undefined)).toBeUndefined();
  });

  it("scopes a media call to its own model and takes ACP agents as providers", async () => {
    vi.stubEnv("OPENCLAW_PROXY_ACTIVE", "1");
    vi.stubEnv("OPENCLAW_MODEL_PROXY", "img/a=http://h:1;img/*=direct;acp:junie/x/y:z=http://h:2");
    const seen = async () => {
      await Promise.resolve();
      return getModelProxyDecision();
    };
    const run = (provider: string, modelId?: string) =>
      runWithModelProxy({ provider, modelId }, seen);
    expect(await run("img", "a")).toEqual({ kind: "url", url: "http://h:1" });
    expect(await run("img")).toEqual({ kind: "direct" });
    expect(await run("acp:junie", "X/Y:Z")).toEqual({ kind: "url", url: "http://h:2" });
    // Another model's decision around the call does not reach it.
    expect(
      await withModelProxyDecision({ kind: "direct" }, () => run("speech", "s")),
    ).toBeUndefined();
    expect(hasModelProxyProvider("ACP:Junie")).toBe(true);
    expect(hasModelProxyProvider("acp:jun")).toBe(false);
    vi.unstubAllEnvs();
  });
});
