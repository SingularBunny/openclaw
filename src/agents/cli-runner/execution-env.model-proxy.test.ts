import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cliModelProxyRefs, resolveCliChildEnv } from "./execution-env.js";

const MANAGED = "http://127.0.0.1:7000";
const refs = (modelId: string, normalizedModel = modelId) =>
  cliModelProxyRefs({
    modelId,
    normalizedModel,
    params: { provider: "claude-cli", modelProvider: "anthropic" },
    backendResolved: { id: "claude-cli" },
  });
const childEnv = (modelId: string, normalizedModel?: string) =>
  resolveCliChildEnv(
    { backend: { command: "claude" } } as Parameters<typeof resolveCliChildEnv>[0],
    { proxyBackendId: "claude-cli", proxyModelRefs: refs(modelId, normalizedModel) },
  ).env;

describe("OPENCLAW_MODEL_PROXY for CLI children", () => {
  beforeEach(() => {
    for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]) {
      vi.stubEnv(key, MANAGED);
    }
    vi.stubEnv("OPENCLAW_PROXY_ACTIVE", "1");
    vi.stubEnv("OPENCLAW_CLI_BACKEND_PROXY", "claude-cli=http://backend:1");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("gives two models of one backend their own proxies, over the backend rule", () => {
    vi.stubEnv(
      "OPENCLAW_MODEL_PROXY",
      "anthropic/claude-opus-5-5=http://opus:1;claude-cli/haiku=direct;anthropic/m=proxy",
    );
    const opus = childEnv("opus", "claude-opus-5-5[1m]");
    expect(opus.HTTPS_PROXY).toBe("http://opus:1");
    expect(opus.OPENCLAW_CLI_MODEL_PROXY).toBe("1");
    const haiku = childEnv("haiku");
    expect(haiku.HTTPS_PROXY).toBeUndefined();
    expect(haiku.OPENCLAW_CLI_MODEL_PROXY).toBe("1");
    expect(childEnv("m").HTTPS_PROXY).toBe(MANAGED);
    const other = childEnv("sonnet");
    expect(other.HTTPS_PROXY).toBe("http://backend:1");
    expect(other.OPENCLAW_CLI_MODEL_PROXY).toBeUndefined();
  });

  it("is off with the managed proxy off and drops an inherited marker", () => {
    vi.stubEnv("OPENCLAW_PROXY_ACTIVE", "");
    vi.stubEnv("OPENCLAW_CLI_MODEL_PROXY", "1");
    vi.stubEnv("OPENCLAW_MODEL_PROXY", "anthropic/*=http://opus:1");
    const env = childEnv("opus");
    expect(env.OPENCLAW_CLI_MODEL_PROXY).toBeUndefined();
    expect(env.HTTPS_PROXY).toBe("http://backend:1");
  });
});
