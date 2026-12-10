import { isLoopbackIpAddress } from "@openclaw/net-policy/ip";
import { isHttpUrl, isWebSocketUrl } from "@openclaw/net-policy/url-protocol";
// Managed proxy lifecycle installs Proxyline, injects process proxy env, and
// restores inherited/direct routing when owner handles stop.
import type {
  ProxylineBypassPolicy,
  ProxylineHandle,
  ProxylineUndiciOptions,
} from "@openclaw/proxyline";
import type { ProxyConfig } from "../../../config/zod-schema.proxy.js";
import { logInfo, logWarn } from "../../../logger.js";
import { applyProcessEnvKeys } from "../../process-env.js";
import { loadProxyline } from "../proxyline-runtime.js";
import { forceResetGlobalDispatcher } from "../undici-global-dispatcher.js";
import {
  getActiveManagedProxyLoopbackMode,
  getActiveManagedProxyUrl,
  registerActiveManagedProxyUrl,
  stopActiveManagedProxyRegistration,
  type ActiveManagedProxyRegistration,
} from "./active-proxy-state.js";
import { getModelProxyDecision } from "./model-proxy-context.js";
import { resetProxyRouteDispatchers } from "./proxy-route-dispatchers.js";
import {
  captureNodeHttpMethods,
  installManagedProxyRouteInterception,
} from "./proxy-route-interception.js";
import { isLoopbackRouteHost, resolveManagedProxyRoutes } from "./proxy-routes.js";
import {
  loadManagedProxyTlsOptions,
  loadManagedProxyTlsOptionsSync,
  resolveManagedProxyCaFileForUrl,
} from "./proxy-tls.js";

type ProxyLoopbackMode = NonNullable<NonNullable<ProxyConfig>["loopbackMode"]>;

/** Process-wide managed proxy handle returned to CLI/gateway startup owners. */
export type ProxyHandle = {
  /** The operator-managed proxy URL injected into process.env. */
  proxyUrl: string;
  /** Restore process-wide proxy state. */
  stop: () => Promise<void>;
  /** Synchronously restore process-wide proxy state during hard process exit. */
  kill: (signal?: NodeJS.Signals) => void;
};

const PROXY_ENV_KEYS = ["http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY"] as const;
const NO_PROXY_ENV_KEYS = ["no_proxy", "NO_PROXY"] as const;
const LOOPBACK_NO_PROXY = "127.0.0.1,localhost,localhost.,::1,[::1],127.0.0.0/8";
let warnedInvalidProxyRoutes: string | undefined;

// Fork: OPENCLAW_PROXY_ROUTES sends chosen hosts directly; read per request so a hot env reload
// applies to the next connection. Loopback keeps proxy.loopbackMode.
// Fork (F110): URL-target hosts stay "proxied" for Proxyline (so a surface the fork does not wrap
// falls back to the managed proxy, never to direct); proxy-route-interception.ts sends them
// through their own proxy URL.
function isManagedProxyRouteBypass(url: string): boolean {
  const parsed = URL.parse(url);
  if (!parsed || isLoopbackRouteHost(parsed.hostname)) {
    return false;
  }
  // Fork (F110): the running model request's own proxy beats the host rules.
  const modelDecision = getModelProxyDecision();
  if (modelDecision) {
    return modelDecision.kind === "direct";
  }
  const resolution = resolveManagedProxyRoutes({
    managedProxyUrl: getActiveManagedProxyUrl()?.href ?? process.env["HTTP_PROXY"],
  });
  if (resolution.kind === "invalid") {
    if (warnedInvalidProxyRoutes !== resolution.error) {
      warnedInvalidProxyRoutes = resolution.error;
      logWarn(
        `proxy: ignoring OPENCLAW_PROXY_ROUTES (${resolution.error}); routing everything through the proxy`,
      );
    }
    return false;
  }
  return resolution.kind === "rules" && resolution.decide(parsed.hostname).kind === "direct";
}

const managedLoopbackBypassPolicy: ProxylineBypassPolicy = ({ url }) =>
  (getActiveManagedProxyLoopbackMode() === "gateway-only" && isLoopbackProxyUrl(url)) ||
  isManagedProxyRouteBypass(url);
const PROXY_ACTIVE_KEYS = [
  "OPENCLAW_PROXY_ACTIVE",
  "OPENCLAW_PROXY_LOOPBACK_MODE",
  "OPENCLAW_PROXY_CA_FILE",
] as const;
const ALL_PROXY_ENV_KEYS = [...PROXY_ENV_KEYS, ...NO_PROXY_ENV_KEYS, ...PROXY_ACTIVE_KEYS] as const;
type ProxyEnvKey = (typeof ALL_PROXY_ENV_KEYS)[number];
type ProxyEnvSnapshot = Record<ProxyEnvKey, string | undefined>;

let proxylineHandle: ProxylineHandle | null = null;
// F110: the managed proxy handle currently installed, so proxy changes re-apply at runtime
// (stop the active one, start the new one) without restarting the Gateway.
let activeManagedProxyHandle: ProxyHandle | null = null;
const MANAGED_PROXY_UNDICI_OPTIONS = Object.freeze({
  allowH2: false,
}) satisfies ProxylineUndiciOptions;

function captureProxyEnv(): ProxyEnvSnapshot {
  return {
    http_proxy: process.env["http_proxy"],
    https_proxy: process.env["https_proxy"],
    HTTP_PROXY: process.env["HTTP_PROXY"],
    HTTPS_PROXY: process.env["HTTPS_PROXY"],
    no_proxy: process.env["no_proxy"],
    NO_PROXY: process.env["NO_PROXY"],
    OPENCLAW_PROXY_ACTIVE: process.env["OPENCLAW_PROXY_ACTIVE"],
    OPENCLAW_PROXY_LOOPBACK_MODE: process.env["OPENCLAW_PROXY_LOOPBACK_MODE"],
    OPENCLAW_PROXY_CA_FILE: process.env["OPENCLAW_PROXY_CA_FILE"],
  };
}

function applyProxyEnv(
  proxyUrl: string,
  loopbackMode: ProxyLoopbackMode,
  proxyCaFile: string | undefined,
): void {
  for (const key of PROXY_ENV_KEYS) {
    process.env[key] = proxyUrl;
  }
  process.env["OPENCLAW_PROXY_ACTIVE"] = "1";
  process.env["OPENCLAW_PROXY_LOOPBACK_MODE"] = loopbackMode;
  if (proxyCaFile) {
    process.env["OPENCLAW_PROXY_CA_FILE"] = proxyCaFile;
  } else {
    delete process.env["OPENCLAW_PROXY_CA_FILE"];
  }
  for (const key of NO_PROXY_ENV_KEYS) {
    process.env[key] = loopbackMode === "gateway-only" ? LOOPBACK_NO_PROXY : "";
  }
}

function restoreInactiveProxyRuntime(snapshot: ProxyEnvSnapshot): void {
  try {
    proxylineHandle?.stop();
  } catch (err) {
    logWarn(`proxy: failed to stop Proxyline: ${String(err)}`);
  }
  proxylineHandle = null;
  // Fork (F110): Proxyline's stop restored node:http(s); drop the per-URL route dispatchers too.
  resetProxyRouteDispatchers();
  applyProcessEnvKeys(ALL_PROXY_ENV_KEYS, snapshot);
  forceResetGlobalDispatcher();
  // If this process itself is a child of an active managed proxy, restoring the
  // local lifecycle should keep inherited proxy routing active.
  ensureInheritedManagedProxyRoutingActive();
}

function stopActiveProxyRegistration(
  registration: ActiveManagedProxyRegistration,
  snapshot: ProxyEnvSnapshot,
): void {
  if (registration.stopped) {
    return;
  }
  stopActiveManagedProxyRegistration(registration);
  restoreInactiveProxyRuntime(snapshot);
}

function createProxyHandle(
  proxyUrl: string,
  registration: ActiveManagedProxyRegistration,
  snapshot: ProxyEnvSnapshot,
): ProxyHandle {
  return {
    proxyUrl,
    stop: async () => stopActiveProxyRegistration(registration, snapshot),
    kill: () => stopActiveProxyRegistration(registration, snapshot),
  };
}

function resolveProxyUrl(config: ProxyConfig | undefined): string {
  const candidate = config?.proxyUrl?.trim() || process.env["OPENCLAW_PROXY_URL"]?.trim();
  if (!candidate) {
    throw new Error(
      "proxy: enabled but no HTTP proxy URL is configured; set proxy.proxyUrl " +
        "or OPENCLAW_PROXY_URL to an http:// or https:// forward proxy.",
    );
  }
  if (!isHttpUrl(candidate)) {
    throw new Error(
      "proxy: enabled but proxy URL is invalid; set proxy.proxyUrl " +
        "or OPENCLAW_PROXY_URL to an http:// or https:// forward proxy.",
    );
  }
  return candidate;
}

function redactProxyUrlForLog(value: string): string {
  return URL.parse(value)?.origin ?? "<invalid proxy URL>";
}

/** Reinstalls Proxyline routing in child processes that inherited active proxy env. */
export function ensureInheritedManagedProxyRoutingActive(): void {
  if (process.env["OPENCLAW_PROXY_ACTIVE"] !== "1") {
    return;
  }
  const proxyUrl = process.env["HTTP_PROXY"];
  if (!proxyUrl || !isHttpUrl(proxyUrl)) {
    return;
  }
  const proxyCaFile = resolveManagedProxyCaFileForUrl({
    proxyUrl,
    caFileOverride: process.env["OPENCLAW_PROXY_CA_FILE"],
  });
  const proxyTls = loadManagedProxyTlsOptionsSync(proxyCaFile);
  applyProxyEnv(proxyUrl, getActiveManagedProxyLoopbackMode() ?? "gateway-only", proxyCaFile);
  const nodeHttpBefore = captureNodeHttpMethods();
  proxylineHandle = loadProxyline().installGlobalProxy({
    mode: "managed",
    proxyUrl,
    ...(proxyTls ? { proxyTls } : {}),
    ifActive: "reuse-compatible",
    bypassPolicy: managedLoopbackBypassPolicy,
    undici: MANAGED_PROXY_UNDICI_OPTIONS,
  });
  // Fork (F110): per-host proxy URLs from OPENCLAW_PROXY_ROUTES.
  installManagedProxyRouteInterception(nodeHttpBefore);
  forceResetGlobalDispatcher({ preserveProxylineManaged: true });
}

/** Starts process-wide managed proxy routing and returns the owner stop handle. */
export async function startProxy(config: ProxyConfig | undefined): Promise<ProxyHandle | null> {
  if (
    config?.enabled === false ||
    (!config?.proxyUrl?.trim() && !process.env["OPENCLAW_PROXY_URL"]?.trim())
  ) {
    return null;
  }

  const proxyUrl = resolveProxyUrl(config);
  const loopbackMode = config?.loopbackMode ?? "gateway-only";
  const proxyCaFile = resolveManagedProxyCaFileForUrl({ proxyUrl, config });
  const proxyTls = await loadManagedProxyTlsOptions(proxyCaFile);
  const registration = registerActiveManagedProxyUrl(new URL(proxyUrl), {
    loopbackMode,
    proxyTls,
  });
  const lifecycleBaseEnvSnapshot = captureProxyEnv();

  try {
    applyProxyEnv(proxyUrl, loopbackMode, proxyCaFile);
    const nodeHttpBefore = captureNodeHttpMethods();
    proxylineHandle = loadProxyline().installGlobalProxy({
      mode: "managed",
      proxyUrl,
      ...(proxyTls ? { proxyTls } : {}),
      ifActive: "replace",
      bypassPolicy: managedLoopbackBypassPolicy,
      undici: MANAGED_PROXY_UNDICI_OPTIONS,
    });
    // Fork (F110): per-host proxy URLs from OPENCLAW_PROXY_ROUTES.
    installManagedProxyRouteInterception(nodeHttpBefore);
    forceResetGlobalDispatcher({ preserveProxylineManaged: true });
  } catch (err) {
    stopActiveManagedProxyRegistration(registration);
    restoreInactiveProxyRuntime(lifecycleBaseEnvSnapshot);
    throw new Error(`proxy: failed to activate external proxy routing: ${String(err)}`, {
      cause: err,
    });
  }

  logInfo(
    `proxy: routing process HTTP traffic through external proxy ${redactProxyUrlForLog(proxyUrl)}`,
  );

  activeManagedProxyHandle = createProxyHandle(proxyUrl, registration, lifecycleBaseEnvSnapshot);
  return activeManagedProxyHandle;
}

/** Stops a managed proxy handle if one was started. */
export async function stopProxy(handle: ProxyHandle | null): Promise<void> {
  if (!handle) {
    return;
  }
  await handle.stop();
  if (handle === activeManagedProxyHandle) {
    activeManagedProxyHandle = null;
  }
}

/** F110: the managed proxy handle currently installed, or null when proxy routing is off. */
export function getActiveManagedProxyHandle(): ProxyHandle | null {
  return activeManagedProxyHandle;
}

/** F110: stop whatever managed proxy is currently active, without a Gateway restart. */
export async function stopActiveManagedProxy(): Promise<void> {
  await stopProxy(activeManagedProxyHandle);
}

/**
 * F110: re-apply proxy config at runtime — stop the active proxy, start the new one — without
 * restarting the Gateway. Returns the new handle (null when the new config disables routing).
 * In-flight requests already dispatched are not interrupted; new requests use the new routing.
 */
export async function reapplyManagedProxy(
  config: ProxyConfig | undefined,
): Promise<ProxyHandle | null> {
  await stopActiveManagedProxy();
  return startProxy(config);
}

function isLoopbackProxyUrl(value: string): boolean {
  const url = URL.parse(value);
  if (!url) {
    return false;
  }
  const hostname = url.hostname.toLowerCase().replace(/\.+$/, "");
  return (
    (isHttpUrl(url) || isWebSocketUrl(url)) &&
    (hostname === "localhost" || isLoopbackIpAddress(hostname))
  );
}

function assertManagedProxyAllowsLoopback(url: string, surface: string): void {
  if (isLoopbackProxyUrl(url) && getActiveManagedProxyLoopbackMode() === "block") {
    throw new Error(
      `proxy: ${surface} connections are blocked by proxy.loopbackMode; ` +
        "run openclaw config set proxy.loopbackMode gateway-only to allow local runtime traffic.",
    );
  }
}

// Keep the existing Gateway client and plugin SDK callback contracts for explicit
// block policy. Default loopback routing no longer needs per-request registration.
export function registerManagedProxyGatewayLoopbackBypass(url: string): (() => void) | undefined {
  assertManagedProxyAllowsLoopback(url, "Gateway loopback control-plane");
  return undefined;
}

export function registerManagedProxyBrowserCdpBypass(url: string): (() => void) | undefined {
  assertManagedProxyAllowsLoopback(url, "Browser loopback CDP");
  return undefined;
}
