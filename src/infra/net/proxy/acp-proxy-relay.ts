// Fork (F110): a loopback HTTP proxy for one ACP session's agent process, so each ACP model can use
// its own proxy profile. One agent process serves every model (a switch is a live ACP request), so
// its proxy environment cannot follow the model; it points here instead, and the relay picks the
// upstream for each new connection: OPENCLAW_MODEL_PROXY `acp:<agent>/<model>`, then
// `acp:<agent>/*`, then the proxy of the agent's own command, then the managed proxy. With the
// managed proxy off everything is direct. It listens on 127.0.0.1 with a random credential that only
// the agent process gets. Proxy URLs and the credential are secrets: nothing here logs them.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import net from "node:net";
import tls from "node:tls";
import { registerForkFeature } from "../../fork-features.js";
import { resolveEnvHttpProxyUrl } from "../proxy-env.js";
import { resolveActiveManagedProxyTlsOptions } from "./active-managed-proxy-tls.js";
import { getActiveManagedProxyUrl } from "./active-proxy-state.js";
import type { ModelProxyDecision } from "./model-proxy-context.js";
import { hasModelProxyProvider, resolveModelProxyDecision } from "./model-proxy.js";
import { isLoopbackRouteHost } from "./proxy-routes.js";

export const ACP_MODEL_PROXY_FEATURE = "acp-model-proxy";
registerForkFeature(ACP_MODEL_PROXY_FEATURE);

const MAX_HEAD_BYTES = 64 * 1024;
const HEAD_TIMEOUT_MS = 15_000;
const CONNECT_TIMEOUT_MS = 30_000;
const HEAD_END = "\r\n\r\n";
const RELAY_USER = "openclaw";

export type AcpProxyRelay = {
  /** Proxy environment of the agent process; holds the relay credential. */
  readonly env: Readonly<Record<string, string>>;
  /** Closes connections that no longer match the current rules and model. */
  sync: () => void;
  close: () => Promise<void>;
};

export type AcpProxyRelayOptions = {
  agent: string;
  /** The session's current ACP model id, read for each connection. */
  getModelId: () => string | undefined;
  /** The proxy the agent's own command names: its upstream when no model rule applies. */
  getAgentProxyUrl?: () => string | undefined;
  /** Hosts the agent's own command connects to directly. */
  noProxy?: string;
};

type Upstream = { kind: "direct" } | { kind: "url"; url: string } | { kind: "blocked" };

function acpProvider(agent: string): string {
  return `acp:${agent.trim().toLowerCase()}`;
}

/** Whether a rule names this ACP agent's models while a managed proxy is active. */
export function hasAcpModelProxyRules(
  agent: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env["OPENCLAW_PROXY_ACTIVE"] === "1" && hasModelProxyProvider(acpProvider(agent), env);
}

function managedProxyUrl(): string | undefined {
  return getActiveManagedProxyUrl()?.href ?? resolveEnvHttpProxyUrl("https", process.env);
}

function resolveUpstream(options: AcpProxyRelayOptions): Upstream {
  if (process.env["OPENCLAW_PROXY_ACTIVE"] !== "1") {
    return { kind: "direct" };
  }
  const agentProxyUrl = options.getAgentProxyUrl?.();
  const decision: ModelProxyDecision =
    // Without a known model only the agent's default rule can match.
    resolveModelProxyDecision({
      provider: acpProvider(options.agent),
      modelId: options.getModelId()?.trim() || "*",
    }) ?? (agentProxyUrl ? { kind: "url", url: agentProxyUrl } : { kind: "proxy" });
  if (decision.kind !== "proxy") {
    return decision;
  }
  const url = managedProxyUrl();
  // The managed proxy is on but unknown: never fall back to a direct connection.
  return url ? { kind: "url", url } : { kind: "blocked" };
}

function upstreamIdentity(upstream: Upstream): string {
  return createHash("sha256")
    .update(upstream.kind === "url" ? `url\0${upstream.url}` : upstream.kind)
    .digest("hex");
}

function reply(socket: net.Socket, status: string, headers: readonly string[] = []): void {
  socket.end(
    [`HTTP/1.1 ${status}`, ...headers, "Content-Length: 0", "Connection: close", "", ""].join(
      "\r\n",
    ),
  );
  // Drain what is left so the reply is not lost to a reset, but do not wait for a silent peer.
  socket.resume();
  setTimeout(() => socket.destroy(), 1_000).unref();
}

/** Reads one HTTP head; the bytes after it are returned and the socket is left paused. */
function readHead(socket: net.Socket, timeoutMs: number): Promise<{ head: string; rest: Buffer }> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const done = (error?: Error, value?: { head: string; rest: Buffer }) => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
      socket.pause();
      if (value) {
        resolve(value);
      } else {
        reject(error ?? new Error("connection closed"));
      }
    };
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf(HEAD_END);
      if (end >= 0 && end <= MAX_HEAD_BYTES) {
        done(undefined, {
          head: buffer.subarray(0, end).toString("latin1"),
          rest: buffer.subarray(end + HEAD_END.length),
        });
      } else if (buffer.length > MAX_HEAD_BYTES) {
        done(new Error("head too large"));
      }
    };
    const onError = (error: Error) => done(error);
    const onClose = () => done();
    const timer = setTimeout(() => done(new Error("timeout")), timeoutMs);
    timer.unref();
    socket.on("data", onData);
    socket.once("error", onError);
    socket.once("close", onClose);
    socket.resume();
  });
}

function headerValue(lines: readonly string[], name: string): string | undefined {
  const prefix = `${name.toLowerCase()}:`;
  return lines
    .find((line) => line.toLowerCase().startsWith(prefix))
    ?.slice(prefix.length)
    .trim();
}

function parseAuthority(value: string): { host: string; port: number } | undefined {
  const url = URL.parse(`http://${value}`);
  const port = Number(/:(\d+)$/.exec(value)?.[1]);
  return url?.hostname && !url.username && Number.isInteger(port) && port > 0 && port <= 65_535
    ? { host: url.hostname.replace(/^\[|\]$/g, ""), port }
    : undefined;
}

function authorityOf(target: { host: string; port: number }): string {
  return `${target.host.includes(":") ? `[${target.host}]` : target.host}:${target.port}`;
}

function proxyAuthorization(url: URL): string | undefined {
  if (!url.username && !url.password) {
    return undefined;
  }
  const decode = (text: string) => {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  };
  return `Basic ${Buffer.from(`${decode(url.username)}:${decode(url.password)}`).toString("base64")}`;
}

function waitForConnect(socket: net.Socket, event: "connect" | "secureConnect"): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error("timeout")), CONNECT_TIMEOUT_MS);
    timer.unref();
    const finish = (error?: Error) => {
      clearTimeout(timer);
      socket.off(event, onConnect);
      socket.off("error", finish);
      socket.off("close", onClose);
      if (error) {
        socket.destroy();
        reject(error);
      } else {
        resolve();
      }
    };
    const onConnect = () => finish();
    const onClose = () => finish(new Error("connection closed"));
    socket.once(event, onConnect);
    socket.once("error", finish);
    socket.once("close", onClose);
  });
}

async function connectProxy(url: URL, track: (socket: net.Socket) => void): Promise<net.Socket> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (url.protocol === "https:") {
    const socket = tls.connect({
      host,
      port: Number(url.port || 443),
      ALPNProtocols: ["http/1.1"],
      ...(net.isIP(host) ? {} : { servername: host }),
      ...resolveActiveManagedProxyTlsOptions({ proxyUrl: url.href }),
    });
    track(socket);
    await waitForConnect(socket, "secureConnect");
    return socket;
  }
  const socket = net.connect({ host, port: Number(url.port || 80) });
  track(socket);
  await waitForConnect(socket, "connect");
  return socket;
}

async function connectDirect(
  target: { host: string; port: number },
  track: (socket: net.Socket) => void,
): Promise<net.Socket> {
  const socket = net.connect(target);
  track(socket);
  await waitForConnect(socket, "connect");
  return socket;
}

/** Opens a tunnel to the target and returns it with any bytes the far side already sent. */
async function openTunnel(
  upstream: { kind: "direct" } | { kind: "url"; url: string },
  target: { host: string; port: number },
  track: (socket: net.Socket) => void,
): Promise<{ socket: net.Socket; rest: Buffer }> {
  if (upstream.kind === "direct") {
    return { socket: await connectDirect(target, track), rest: Buffer.alloc(0) };
  }
  const url = new URL(upstream.url);
  const socket = await connectProxy(url, track);
  const authority = authorityOf(target);
  const authorization = proxyAuthorization(url);
  socket.write(
    [
      `CONNECT ${authority} HTTP/1.1`,
      `Host: ${authority}`,
      ...(authorization ? [`Proxy-Authorization: ${authorization}`] : []),
      "",
      "",
    ].join("\r\n"),
  );
  const { head, rest } = await readHead(socket, CONNECT_TIMEOUT_MS);
  if (!/^HTTP\/1\.[01] 2\d\d(?: |$)/.test(head.split("\r\n", 1)[0] ?? "")) {
    socket.destroy();
    throw new Error("upstream proxy refused the tunnel");
  }
  return { socket, rest };
}

/** Starts the relay of one ACP session; it keeps no reference that holds the process open. */
export async function startAcpProxyRelay(options: AcpProxyRelayOptions): Promise<AcpProxyRelay> {
  const secret = randomBytes(32).toString("hex");
  const expected = createHash("sha256")
    .update(`Basic ${Buffer.from(`${RELAY_USER}:${secret}`).toString("base64")}`)
    .digest();
  const authorized = (value: string | undefined) =>
    timingSafeEqual(
      createHash("sha256")
        .update(value ?? "")
        .digest(),
      expected,
    );
  const connections = new Map<net.Socket, { identity?: string; sockets: Set<net.Socket> }>();

  const handle = async (client: net.Socket) => {
    const state: { identity?: string; sockets: Set<net.Socket> } = { sockets: new Set() };
    connections.set(client, state);
    const track = (socket: net.Socket) => {
      state.sockets.add(socket);
      socket.on("error", () => client.destroy());
      socket.once("close", () => state.sockets.delete(socket));
    };
    client.on("error", () => undefined);
    client.once("close", () => {
      connections.delete(client);
      for (const socket of state.sockets) {
        socket.destroy();
      }
    });
    const { head, rest } = await readHead(client, HEAD_TIMEOUT_MS);
    const [requestLine = "", ...headers] = head.split("\r\n");
    const [method = "", uri = "", version = ""] = requestLine.split(" ");
    if (!authorized(headerValue(headers, "Proxy-Authorization"))) {
      reply(client, "407 Proxy Authentication Required", [
        'Proxy-Authenticate: Basic realm="OpenClaw ACP relay"',
      ]);
      return;
    }
    const isConnect = method === "CONNECT";
    const url = isConnect ? undefined : URL.parse(uri);
    const target = isConnect
      ? parseAuthority(uri)
      : url?.protocol === "http:"
        ? {
            host: url.hostname.replace(/^\[|\]$/g, ""),
            port: Number(url.port || 80),
          }
        : undefined;
    if (!target || !/^HTTP\/1\.[01]$/.test(version)) {
      reply(client, "400 Bad Request");
      return;
    }
    // Loopback destinations are local services: never through a proxy.
    const loopback = isLoopbackRouteHost(
      target.host.includes(":") ? `[${target.host}]` : target.host,
    );
    const upstream: Upstream = loopback ? { kind: "direct" } : resolveUpstream(options);
    if (!loopback) {
      state.identity = upstreamIdentity(upstream);
    }
    if (upstream.kind === "blocked") {
      reply(client, "502 Bad Gateway");
      return;
    }
    let remote: { socket: net.Socket; rest: Buffer };
    try {
      if (isConnect) {
        remote = await openTunnel(upstream, target, track);
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      } else {
        const proxyUrl = upstream.kind === "url" ? new URL(upstream.url) : undefined;
        const socket = proxyUrl
          ? await connectProxy(proxyUrl, track)
          : await connectDirect(target, track);
        const authorization = proxyUrl ? proxyAuthorization(proxyUrl) : undefined;
        socket.write(
          [
            `${method} ${proxyUrl ? uri : `${url!.pathname}${url!.search}`} ${version}`,
            ...headers.filter((line) => !/^(?:proxy-[a-z-]+|connection):/i.test(line)),
            ...(authorization ? [`Proxy-Authorization: ${authorization}`] : []),
            // One request per connection: the next one is decided again.
            "Connection: close",
            "",
            "",
          ].join("\r\n"),
          "latin1",
        );
        remote = { socket, rest: Buffer.alloc(0) };
      }
    } catch {
      // The reason can name the proxy: the agent only learns that the gateway step failed.
      reply(client, "502 Bad Gateway");
      return;
    }
    if (client.destroyed) {
      remote.socket.destroy();
      return;
    }
    if (rest.length > 0) {
      remote.socket.write(rest);
    }
    if (remote.rest.length > 0) {
      client.write(remote.rest);
    }
    remote.socket.once("close", () => client.destroySoon());
    client.pipe(remote.socket);
    remote.socket.pipe(client);
  };

  const server = net.createServer({ allowHalfOpen: true }, (client) => {
    handle(client).catch(() => client.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port: 0 }, () => {
      server.off("error", reject);
      resolve();
    });
  });
  server.unref();
  const address = server.address() as net.AddressInfo;
  const relayUrl = `http://${RELAY_USER}:${secret}@127.0.0.1:${address.port}`;
  const noProxy = [
    ...new Set(
      ["localhost", "127.0.0.1", "::1", ...(options.noProxy ?? "").split(",")]
        .map((part) => part.trim())
        .filter(Boolean),
    ),
  ].join(",");
  return {
    env: Object.freeze({
      HTTPS_PROXY: relayUrl,
      HTTP_PROXY: relayUrl,
      ALL_PROXY: relayUrl,
      https_proxy: relayUrl,
      http_proxy: relayUrl,
      all_proxy: relayUrl,
      NO_PROXY: noProxy,
      no_proxy: noProxy,
    }),
    sync: () => {
      const identity = upstreamIdentity(resolveUpstream(options));
      for (const [client, state] of connections) {
        if (state.identity !== undefined && state.identity !== identity) {
          client.destroy();
        }
      }
    },
    close: async () => {
      const closed = new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      for (const client of connections.keys()) {
        client.destroy();
      }
      await closed;
    },
  };
}
