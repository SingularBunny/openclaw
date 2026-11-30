// Fork (F110): sends hosts whose `OPENCLAW_PROXY_ROUTES` rule names a proxy URL through that URL
// while the managed proxy (Proxyline) is installed. Proxyline routes through one proxy URL, so the
// fork wraps the two process-wide surfaces Proxyline owns:
// - the installed undici dispatcher (global fetch, undici request/stream, undici WebSocket): its
//   dispatch() sends route-URL hosts to a cached per-URL ProxyAgent and leaves the rest to Proxyline;
// - node:http/https request()/get() (ws and other Node agent users): route-URL hosts use the
//   pre-Proxyline method with a cached per-URL Node proxy agent; the rest use Proxyline's methods.
// The rules are read per request, so a hot env reload applies to the next connection. Stopping
// Proxyline restores the original methods and drops its dispatcher, which removes both wrappers.
import http from "node:http";
import https from "node:https";
import { isProxylineDispatcher } from "@openclaw/proxyline/dispatcher-brand";
import { createNodeProxyAgent } from "../node-proxy-agent.js";
import {
  createProxyRouteUndiciDispatcher,
  loadUndiciGlobalDispatcherDeps,
} from "../undici-runtime.js";
import { getActiveManagedProxyUrl } from "./active-proxy-state.js";
import { getProxyRouteNodeAgent } from "./proxy-route-dispatchers.js";
import { resolveManagedProxyRouteUrl } from "./proxy-routes.js";

const ROUTED = Symbol.for("openclaw.fork.proxyRouteInterception");

type NodeHttpMethod = (...args: unknown[]) => http.ClientRequest;
type RoutedNodeHttpMethod = NodeHttpMethod & { [ROUTED]?: { original: NodeHttpMethod } };
type UndiciDispatcher = import("undici").Dispatcher;
type DispatchOptions = Parameters<UndiciDispatcher["dispatch"]>[0];
type DispatchHandler = Parameters<UndiciDispatcher["dispatch"]>[1];

/** Node HTTP methods as they were before Proxyline installed, for route-URL requests. */
export type NodeHttpMethodSnapshot = {
  httpRequest: NodeHttpMethod;
  httpGet: NodeHttpMethod;
  httpsRequest: NodeHttpMethod;
  httpsGet: NodeHttpMethod;
};

function unwrap(method: NodeHttpMethod): NodeHttpMethod {
  return (method as RoutedNodeHttpMethod)[ROUTED]?.original ?? method;
}

/** Captures node:http/https methods before Proxyline patches them (unwrapping fork wrappers). */
export function captureNodeHttpMethods(): NodeHttpMethodSnapshot {
  return {
    httpRequest: unwrap(http.request as unknown as NodeHttpMethod),
    httpGet: unwrap(http.get as unknown as NodeHttpMethod),
    httpsRequest: unwrap(https.request as unknown as NodeHttpMethod),
    httpsGet: unwrap(https.get as unknown as NodeHttpMethod),
  };
}

function managedProxyUrl(): string | undefined {
  return getActiveManagedProxyUrl()?.href ?? process.env["HTTP_PROXY"];
}

/** The route proxy URL for a target, or undefined for proxy/direct/loopback/unset. */
export function resolveRouteProxyUrlForTarget(target: string | URL): string | undefined {
  return resolveManagedProxyRouteUrl(target, process.env, managedProxyUrl());
}

function dispatchTargetUrl(options: DispatchOptions): string | undefined {
  if (options.origin !== undefined) {
    const origin = options.origin.toString().replace(/\/$/, "");
    const path = options.path.startsWith("/") ? options.path : `/${options.path}`;
    return URL.parse(`${origin}${path}`)?.href;
  }
  return URL.parse(options.path)?.href;
}

function normalizeDispatchOptions(options: DispatchOptions): DispatchOptions {
  if (options.origin === undefined || !/^https?:\/\//i.test(options.path)) {
    return options;
  }
  const pathUrl = new URL(options.path);
  return { ...options, path: `${pathUrl.pathname}${pathUrl.search}` };
}

/** Wraps dispatch() of Proxyline's installed dispatcher once; returns true when it wrapped. */
export function interceptManagedProxyDispatcher(dispatcher: UndiciDispatcher): boolean {
  const record = dispatcher as UndiciDispatcher & { [ROUTED]?: true };
  if (record[ROUTED]) {
    return false;
  }
  const original = dispatcher.dispatch.bind(dispatcher);
  Object.defineProperty(dispatcher, "dispatch", {
    configurable: true,
    writable: true,
    value: (options: DispatchOptions, handler: DispatchHandler): boolean => {
      const target = dispatchTargetUrl(options);
      const routeUrl = target ? resolveRouteProxyUrlForTarget(target) : undefined;
      if (!routeUrl) {
        return original(options, handler);
      }
      return createProxyRouteUndiciDispatcher(routeUrl).dispatch(
        normalizeDispatchOptions(options),
        handler,
      );
    },
  });
  Object.defineProperty(dispatcher, ROUTED, { value: true });
  return true;
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !(value instanceof URL)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Destination of a node:http(s) request() / get() call, from its URL and options. */
export function nodeRequestTargetUrl(
  args: readonly unknown[],
  defaultProtocol: "http" | "https",
): URL | undefined {
  const first = args[0];
  const base =
    typeof first === "string" || first instanceof URL ? URL.parse(String(first)) : undefined;
  const options = base === undefined ? readRecord(first) : readRecord(args[1]);
  const protocol =
    (typeof options?.["protocol"] === "string" ? options["protocol"] : undefined) ??
    base?.protocol ??
    `${defaultProtocol}:`;
  const hostOption =
    typeof options?.["hostname"] === "string"
      ? options["hostname"]
      : typeof options?.["host"] === "string"
        ? options["host"].replace(/:\d+$/, "")
        : undefined;
  const host = hostOption ?? base?.hostname;
  if (!host) {
    return undefined;
  }
  const bracketed = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  const port = options?.["port"] ?? base?.port;
  const portText = port === undefined || port === null || port === "" ? "" : `:${String(port)}`;
  return URL.parse(`${protocol}//${bracketed}${portText}/`) ?? undefined;
}

function withAgent(args: readonly unknown[], agent: http.Agent): unknown[] {
  const first = args[0];
  const strip = (options: Record<string, unknown>) => {
    const next: Record<string, unknown> = { ...options, agent };
    // A caller connection factory would bypass the agent (Proxyline drops it the same way).
    delete next["createConnection"];
    return next;
  };
  if (typeof first === "string" || first instanceof URL) {
    if (typeof args[1] === "function") {
      return [first, { agent }, args[1]];
    }
    return [first, strip(readRecord(args[1]) ?? {}), ...args.slice(2)];
  }
  return [strip(readRecord(first) ?? {}), ...args.slice(1)];
}

function routeNodeAgent(proxyUrl: string): http.Agent {
  return getProxyRouteNodeAgent(proxyUrl, (uri) =>
    createNodeProxyAgent({ mode: "explicit", proxyUrl: uri }),
  );
}

function wrapNodeMethod(
  current: NodeHttpMethod,
  original: NodeHttpMethod,
  defaultProtocol: "http" | "https",
): NodeHttpMethod {
  const wrapped: RoutedNodeHttpMethod = (...args: unknown[]) => {
    const target = nodeRequestTargetUrl(args, defaultProtocol);
    const routeUrl = target ? resolveRouteProxyUrlForTarget(target) : undefined;
    if (!routeUrl) {
      return current(...args);
    }
    return original(...withAgent(args, routeNodeAgent(routeUrl)));
  };
  wrapped[ROUTED] = { original };
  return wrapped;
}

function isRouted(method: unknown): boolean {
  return typeof method === "function" && (method as RoutedNodeHttpMethod)[ROUTED] !== undefined;
}

/**
 * Installs the route-URL wrappers over the surfaces Proxyline just installed. Idempotent: a reused
 * Proxyline runtime keeps the existing wrappers.
 */
export function installManagedProxyRouteInterception(before: NodeHttpMethodSnapshot): void {
  const dispatcher = loadUndiciGlobalDispatcherDeps().getGlobalDispatcher();
  if (isProxylineDispatcher(dispatcher)) {
    interceptManagedProxyDispatcher(dispatcher);
  }
  const httpModule = http as unknown as Record<"request" | "get", NodeHttpMethod>;
  const httpsModule = https as unknown as Record<"request" | "get", NodeHttpMethod>;
  const slots = [
    [httpModule, "request", before.httpRequest, "http"],
    [httpModule, "get", before.httpGet, "http"],
    [httpsModule, "request", before.httpsRequest, "https"],
    [httpsModule, "get", before.httpsGet, "https"],
  ] as const;
  for (const [module, name, original, protocol] of slots) {
    const current = module[name];
    // Unpatched methods mean Proxyline is not active; leave them alone.
    if (isRouted(current) || current === original) {
      continue;
    }
    module[name] = wrapNodeMethod(current, original, protocol);
  }
}
