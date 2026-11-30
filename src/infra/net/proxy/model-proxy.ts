// Fork (F110): per-model proxy profiles. `OPENCLAW_MODEL_PROXY` = `<provider>/<model id>=<target>;...`
// with target `proxy` (the managed proxy), `direct` or an http(s) proxy URL; `<provider>/*` is the
// provider default. Refs match exactly, case-insensitively; an exact model beats its provider
// default, and both beat OPENCLAW_CLI_BACKEND_PROXY and OPENCLAW_PROXY_ROUTES. Rules apply only
// while the managed proxy is active (`proxy.enabled=false` = everything direct) and never to
// loopback hosts. Read per request or CLI run, so a hot env reload applies to the next one.
// URLs are secrets: nothing here logs a rule's value.
import { logWarn } from "../../../logger.js";
import { registerForkFeature } from "../../fork-features.js";
import { withModelProxyDecision, type ModelProxyDecision } from "./model-proxy-context.js";
import { parseProxyRouteTarget, sameProxyUrl, type ProxyRouteTarget } from "./proxy-routes.js";

export const MODEL_PROXY_ENV = "OPENCLAW_MODEL_PROXY";
export const MODEL_PROXY_FEATURE = "model-proxy";
registerForkFeature(MODEL_PROXY_FEATURE);

export type ModelProxyRef = { provider: string; modelId: string };

export type ParsedModelProxy = {
  rules: ReadonlyMap<string, ProxyRouteTarget>;
  /** Redacted: rule numbers and reasons only. */
  errors: readonly string[];
};

// The `=` of a rule is the one before a URL (which may hold `=` itself), else the last one: model
// ids may hold `=`. A `;` inside a URL must be written %3B.
function splitRule(rule: string): { ref: string; target?: ProxyRouteTarget } | undefined {
  const url = /[=]\s*[a-z][a-z0-9+.-]*:\/\//i.exec(rule);
  const eq = url ? url.index : rule.lastIndexOf("=");
  if (eq <= 0) {
    return undefined;
  }
  const ref = rule.slice(0, eq).trim().toLowerCase();
  const slash = ref.indexOf("/");
  if (slash <= 0 || slash === ref.length - 1 || /\s/.test(ref)) {
    return undefined;
  }
  return { ref, target: parseProxyRouteTarget(rule.slice(eq + 1)) };
}

/**
 * Parses the rules. A rule with a readable ref but a broken or contradicting target sends that model
 * through the managed proxy: a typo must not turn into a direct connection by a lower rule.
 */
export function parseModelProxy(raw: string): ParsedModelProxy {
  const rules = new Map<string, ProxyRouteTarget>();
  const errors: string[] = [];
  const parts = raw
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
  for (const [index, part] of parts.entries()) {
    const rule = splitRule(part);
    if (!rule) {
      errors.push(`rule ${index + 1} is not <provider>/<model>=<target> and is ignored`);
      continue;
    }
    if (!rule.target) {
      errors.push(
        `rule ${index + 1} target must be proxy, direct or an http(s) proxy URL; that model uses the managed proxy`,
      );
      rules.set(rule.ref, { kind: "proxy" });
      continue;
    }
    if (rules.has(rule.ref)) {
      errors.push(`rule ${index + 1} repeats a model; that model uses the managed proxy`);
      rules.set(rule.ref, { kind: "proxy" });
      continue;
    }
    rules.set(rule.ref, rule.target);
  }
  return { rules, errors };
}

let cached: { raw: string; parsed: ParsedModelProxy } | undefined;

function readModelProxy(env: NodeJS.ProcessEnv): ParsedModelProxy | undefined {
  const raw = env[MODEL_PROXY_ENV]?.trim();
  if (!raw) {
    return undefined;
  }
  if (cached?.raw !== raw) {
    cached = { raw, parsed: parseModelProxy(raw) };
    for (const error of cached.parsed.errors) {
      logWarn(`proxy: ${MODEL_PROXY_ENV} ${error}`);
    }
  }
  return cached.parsed;
}

/**
 * The decision for a model, or undefined without a rule or an active managed proxy. `refs` are the
 * names one model goes by (a CLI run has a runtime id and a provider id, an alias and a full id):
 * any exact match wins over any provider default, in the given order.
 */
export function resolveModelProxyDecision(
  refs: ModelProxyRef | readonly ModelProxyRef[],
  env: NodeJS.ProcessEnv = process.env,
): ModelProxyDecision | undefined {
  if (env["OPENCLAW_PROXY_ACTIVE"] !== "1") {
    return undefined;
  }
  const rules = readModelProxy(env)?.rules;
  if (!rules?.size) {
    return undefined;
  }
  const list = (Array.isArray(refs) ? refs : [refs]) as readonly ModelProxyRef[];
  const provider = (ref: ModelProxyRef) => ref.provider.trim().toLowerCase();
  let target: ProxyRouteTarget | undefined;
  for (const ref of list) {
    target ??= rules.get(`${provider(ref)}/${ref.modelId.trim().toLowerCase()}`);
  }
  for (const ref of list) {
    target ??= rules.get(`${provider(ref)}/*`);
  }
  // The managed proxy's own URL is the managed proxy: it keeps its TLS options.
  return target?.kind === "url" && sameProxyUrl(target.url, env["HTTP_PROXY"])
    ? { kind: "proxy" }
    : target;
}

/** Distinct URL targets of the current rules, for keeping their dispatchers. */
export function listModelProxyUrls(env: NodeJS.ProcessEnv = process.env): ReadonlySet<string> {
  const urls = new Set<string>();
  for (const target of readModelProxy(env)?.rules.values() ?? []) {
    if (target.kind === "url") {
      urls.add(target.url);
    }
  }
  return urls;
}

/** Whether any rule names a model of this provider (`<provider>/…`). */
export function hasModelProxyProvider(
  provider: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const prefix = `${provider.trim().toLowerCase()}/`;
  return [...(readModelProxy(env)?.rules.keys() ?? [])].some((ref) => ref.startsWith(prefix));
}

/** Runs a provider call under its model's rule: image, video, music, speech, embeddings. */
export function runWithModelProxy<T>(
  ref: { provider: string; modelId: string | undefined },
  run: () => T,
): T {
  // An unnamed model can only match its provider's default rule.
  return withModelProxyDecision(
    resolveModelProxyDecision({ provider: ref.provider, modelId: ref.modelId?.trim() || "*" }),
    run,
  );
}
