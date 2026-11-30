// Fork (F110): one undici dispatcher and one Node agent per distinct `OPENCLAW_PROXY_ROUTES` URL
// target. Entries are created on first use; when the rules change (hot env reload) the entries of
// URLs no longer named by any rule are closed on the next lookup. Proxy URLs can hold credentials:
// this module never logs them.
import { MODEL_PROXY_ENV, listModelProxyUrls } from "./model-proxy.js";
import { PROXY_ROUTES_ENV, listProxyRouteUrls } from "./proxy-routes.js";

type ClosableDispatcher = { close: () => Promise<void> | void };
type DestroyableAgent = { destroy: () => void };

const undiciDispatchers = new Map<string, ClosableDispatcher>();
const nodeAgents = new Map<string, DestroyableAgent>();
let syncedRoutesRaw: string | undefined;

function closeQuietly(dispatcher: ClosableDispatcher): void {
  try {
    // close() lets in-flight requests finish; a closing failure must not break routing.
    void Promise.resolve(dispatcher.close()).catch(() => undefined);
  } catch {
    // ignore
  }
}

/** Closes cached dispatchers and agents whose URL no current rule names. */
export function syncProxyRouteDispatchers(env: NodeJS.ProcessEnv = process.env): void {
  const raw = `${env[PROXY_ROUTES_ENV]?.trim() ?? ""}\0${env[MODEL_PROXY_ENV]?.trim() ?? ""}`;
  if (raw === syncedRoutesRaw) {
    return;
  }
  syncedRoutesRaw = raw;
  const active = new Set([...listProxyRouteUrls(env), ...listModelProxyUrls(env)]);
  for (const [url, dispatcher] of undiciDispatchers) {
    if (!active.has(url)) {
      undiciDispatchers.delete(url);
      closeQuietly(dispatcher);
    }
  }
  for (const [url, agent] of nodeAgents) {
    if (!active.has(url)) {
      nodeAgents.delete(url);
      agent.destroy();
    }
  }
}

/** Returns the cached undici dispatcher for a route proxy URL, creating it on first use. */
export function getProxyRouteUndiciDispatcher<T extends ClosableDispatcher>(
  proxyUrl: string,
  create: (proxyUrl: string) => T,
): T {
  syncProxyRouteDispatchers();
  const existing = undiciDispatchers.get(proxyUrl);
  if (existing) {
    return existing as T;
  }
  const created = create(proxyUrl);
  undiciDispatchers.set(proxyUrl, created);
  return created;
}

/** Returns the cached Node HTTP(S) agent for a route proxy URL, creating it on first use. */
export function getProxyRouteNodeAgent<T extends DestroyableAgent>(
  proxyUrl: string,
  create: (proxyUrl: string) => T,
): T {
  syncProxyRouteDispatchers();
  const existing = nodeAgents.get(proxyUrl);
  if (existing) {
    return existing as T;
  }
  const created = create(proxyUrl);
  nodeAgents.set(proxyUrl, created);
  return created;
}

/** Closes every cached route dispatcher and agent (managed proxy stop, tests). */
export function resetProxyRouteDispatchers(): void {
  for (const dispatcher of undiciDispatchers.values()) {
    closeQuietly(dispatcher);
  }
  for (const agent of nodeAgents.values()) {
    agent.destroy();
  }
  undiciDispatchers.clear();
  nodeAgents.clear();
  syncedRoutesRaw = undefined;
}

/** Test helper: the URLs with a cached dispatcher or agent. */
export function listCachedProxyRouteUrls(): { undici: string[]; node: string[] } {
  return { undici: [...undiciDispatchers.keys()], node: [...nodeAgents.keys()] };
}
