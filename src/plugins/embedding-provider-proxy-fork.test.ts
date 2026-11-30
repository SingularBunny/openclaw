import { afterEach, expect, it, vi } from "vitest";
import { getModelProxyDecision } from "../infra/net/proxy/model-proxy-context.js";
import { withEmbeddingModelProxy } from "./embedding-provider-proxy-fork.js";
import type { EmbeddingProviderAdapter } from "./embedding-provider-types.js";

afterEach(() => vi.unstubAllEnvs());

it("runs embedding calls under their model's proxy rule, read per call", async () => {
  vi.stubEnv("OPENCLAW_PROXY_ACTIVE", "1");
  vi.stubEnv("OPENCLAW_MODEL_PROXY", "emb/big=http://h:1");
  const seen: unknown[] = [];
  const note = async <T>(value: T) => {
    await Promise.resolve();
    seen.push(getModelProxyDecision());
    return value;
  };
  const adapter: EmbeddingProviderAdapter = {
    id: "emb",
    transport: "remote",
    create: async (options) => {
      await note(undefined);
      return {
        provider: {
          id: "emb",
          model: options.model,
          embed: () => note([1]),
          embedBatch: () => note([[1]]),
        },
        runtime: { id: "emb", batchEmbed: () => note([[1]]) },
      };
    },
  };
  const proxied = withEmbeddingModelProxy(adapter);
  expect(withEmbeddingModelProxy(adapter)).toBe(proxied);
  const { provider, runtime } = await proxied.create({ config: {}, model: "big" });
  await provider!.embed("a");
  await provider!.embedBatch(["a"]);
  vi.stubEnv("OPENCLAW_MODEL_PROXY", "emb/*=direct");
  await runtime!.batchEmbed!({} as never);
  const url = { kind: "url", url: "http://h:1" };
  expect(seen).toEqual([url, url, url, { kind: "direct" }]);
  const local = { ...adapter, transport: "local" as const };
  expect(withEmbeddingModelProxy(local)).toBe(local);
});
