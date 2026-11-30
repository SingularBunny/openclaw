// Fork (F110): embedding calls run under the proxy profile of their model (OPENCLAW_MODEL_PROXY).
import {
  getModelProxyDecision,
  withModelProxyDecision,
} from "../infra/net/proxy/model-proxy-context.js";
import { resolveModelProxyDecision } from "../infra/net/proxy/model-proxy.js";
import type { EmbeddingProviderAdapter } from "./embedding-provider-types.js";

const wrapped = new WeakMap<EmbeddingProviderAdapter, EmbeddingProviderAdapter>();

/** The same adapter whose created providers call upstream under their model's proxy rule. */
export function withEmbeddingModelProxy(
  adapter: EmbeddingProviderAdapter,
): EmbeddingProviderAdapter {
  // A local model has no upstream.
  if (adapter.transport === "local") {
    return adapter;
  }
  const known = wrapped.get(adapter);
  if (known) {
    return known;
  }
  const proxied: EmbeddingProviderAdapter = {
    ...adapter,
    create: async (options) => {
      const provider = options.provider ?? adapter.id;
      const scope = <T>(modelId: string, run: () => T): T =>
        // An adapter built on another one runs inside the outer adapter's decision.
        withModelProxyDecision(
          resolveModelProxyDecision({ provider, modelId: modelId.trim() || "*" }) ??
            getModelProxyDecision(),
          run,
        );
      const created = await scope(options.model, () => adapter.create(options));
      const { provider: instance, runtime } = created;
      if (!instance) {
        return created;
      }
      const run = <T>(call: () => T): T => scope(instance.model, call);
      const embed = instance.embed.bind(instance);
      const embedBatch = instance.embedBatch.bind(instance);
      instance.embed = (input, callOptions) => run(() => embed(input, callOptions));
      instance.embedBatch = (inputs, callOptions) => run(() => embedBatch(inputs, callOptions));
      if (!runtime?.batchEmbed) {
        return created;
      }
      const batchEmbed = runtime.batchEmbed.bind(runtime);
      return {
        ...created,
        runtime: { ...runtime, batchEmbed: (batch) => run(() => batchEmbed(batch)) },
      };
    },
  };
  wrapped.set(adapter, proxied);
  return proxied;
}
