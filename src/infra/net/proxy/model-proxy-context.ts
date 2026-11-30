// Fork (F110): the per-model proxy decision of the model request running in this async context.
// proxy-routes.ts reads it before the host rules, so every surface that honors OPENCLAW_PROXY_ROUTES
// honors OPENCLAW_MODEL_PROXY for that request. Holds URLs (secrets): never log a decision.
import { createHash } from "node:crypto";
import { AsyncContext } from "../../../shared/async-context.js";
import { runInDetachedAsyncContext } from "../../../shared/detached-async-context.js";

export type ModelProxyDecision =
  | { kind: "proxy" }
  | { kind: "direct" }
  | { kind: "url"; url: string };

const modelProxyContext = new AsyncContext<ModelProxyDecision>(Symbol("modelProxyDecision"));

export function withModelProxyDecision<T>(
  decision: ModelProxyDecision | undefined,
  run: () => T,
): T {
  return modelProxyContext.run(decision, run);
}

export function getModelProxyDecision(): ModelProxyDecision | undefined {
  return modelProxyContext.getStore();
}

/** Identity of the current decision for connection reuse keys: a hash, never the URL. */
export function modelProxyIdentity(
  decision: ModelProxyDecision | undefined = getModelProxyDecision(),
): string | undefined {
  if (!decision) {
    return undefined;
  }
  return createHash("sha256")
    .update(decision.kind === "url" ? `url\0${decision.url}` : decision.kind)
    .digest("hex");
}

/** Detaches from the request context but keeps its proxy decision (a cached socket's connect). */
export function runDetachedKeepingModelProxy<T>(run: () => T): T {
  const decision = getModelProxyDecision();
  return runInDetachedAsyncContext(() =>
    decision ? withModelProxyDecision(decision, run) : run(),
  );
}
