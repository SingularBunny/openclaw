// Fork (F110): OPENCLAW_PROXY_ROUTES URL targets with the real Proxyline runtime installed by
// startProxy: global fetch and node:http send a routed host through its own proxy URL (with proxy
// credentials), other hosts through the managed proxy, and a hot env change switches the URL and
// closes the replaced dispatcher.
import { once } from "node:events";
import http from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../../../logger.js", () => ({
  logInfo: vi.fn(),
  logWarn: vi.fn(),
}));

import { resolveEnvNodeProxyUrlForTarget } from "../node-proxy-agent.js";
import { createHttp1EnvHttpProxyAgent, loadUndiciRuntimeDeps } from "../undici-runtime.js";
import { startProxy, stopProxy, type ProxyHandle } from "./proxy-lifecycle.js";
import {
  getProxyRouteUndiciDispatcher,
  listCachedProxyRouteUrls,
  resetProxyRouteDispatchers,
} from "./proxy-route-dispatchers.js";
import { nodeRequestTargetUrl } from "./proxy-route-interception.js";

type Seen = { authority: string; auth: string | undefined; method: string };

const sockets = new Set<Duplex>();
const servers: http.Server[] = [];

async function listen(server: http.Server): Promise<number> {
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("no port");
  }
  return address.port;
}

function track(socket: Duplex): void {
  sockets.add(socket);
  socket.once("close", () => sockets.delete(socket));
}

async function startOrigin(): Promise<number> {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/plain", connection: "close" });
    res.end(`origin ${req.headers.host ?? ""}`);
  });
  server.on("connection", track);
  return await listen(server);
}

async function startFakeProxy(originPort: number): Promise<{ port: number; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    // Forward-proxy form: absolute URL; answer for the origin.
    seen.push({
      authority: `${URL.parse(req.url ?? "")?.hostname ?? ""}:80`,
      auth: req.headers["proxy-authorization"],
      method: req.method ?? "",
    });
    res.writeHead(200, { "content-type": "text/plain", connection: "close" });
    res.end("forwarded");
  });
  server.on("connection", track);
  server.on("connect", (req, socket, head) => {
    track(socket);
    seen.push({
      authority: req.url ?? "",
      auth: req.headers["proxy-authorization"],
      method: "CONNECT",
    });
    const upstream = net.connect(originPort, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) {
        upstream.write(head);
      }
      socket.pipe(upstream).pipe(socket);
    });
    track(upstream);
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  return { port: await listen(server), seen };
}

function nodeGet(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (body += chunk));
      res.on("end", () => resolve(body));
    });
    req.on("error", reject);
  });
}

const savedEnv = { ...process.env };
let handle: ProxyHandle | null = null;
let managed: { port: number; seen: Seen[] };
let routeA: { port: number; seen: Seen[] };
let routeB: { port: number; seen: Seen[] };

beforeAll(async () => {
  const originPort = await startOrigin();
  managed = await startFakeProxy(originPort);
  routeA = await startFakeProxy(originPort);
  routeB = await startFakeProxy(originPort);
});

afterAll(async () => {
  for (const socket of sockets) {
    socket.destroy();
  }
  await Promise.all(
    servers.map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

describe("OPENCLAW_PROXY_ROUTES URL targets with Proxyline", () => {
  afterEach(async () => {
    await stopProxy(handle);
    handle = null;
    for (const key of Object.keys(process.env)) {
      if (!(key in savedEnv)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, savedEnv);
  });

  it("routes fetch and node:http per host, and follows a hot env change", async () => {
    process.env.OPENCLAW_PROXY_ROUTES = `example.test=http://user:s3cret@127.0.0.1:${routeA.port};*=proxy`;
    handle = await startProxy({ enabled: true, proxyUrl: `http://127.0.0.1:${managed.port}` });

    const routed = await fetch("http://api.example.test/one");
    await routed.text();
    expect(routeA.seen.map((entry) => entry.authority)).toEqual(["api.example.test:80"]);
    expect(routeA.seen[0]?.auth).toBe(`Basic ${Buffer.from("user:s3cret").toString("base64")}`);
    expect(managed.seen).toEqual([]);

    const other = await fetch("http://other.test/two");
    await other.text();
    expect(managed.seen.map((entry) => entry.authority)).toEqual(["other.test:80"]);
    expect(routeA.seen).toHaveLength(1);

    await nodeGet("http://www.example.test/three");
    expect(routeA.seen.map((entry) => entry.authority)).toContain("www.example.test:80");
    expect(routeA.seen.at(-1)?.auth).toBeDefined();
    await nodeGet("http://elsewhere.test/four");
    expect(managed.seen.map((entry) => entry.authority)).toContain("elsewhere.test:80");

    const routeAUrl = `http://user:s3cret@127.0.0.1:${routeA.port}`;
    expect(listCachedProxyRouteUrls().undici).toEqual([routeAUrl]);

    // Hot env reload: the next request uses the new URL; the replaced dispatcher is dropped.
    process.env.OPENCLAW_PROXY_ROUTES = `example.test=http://127.0.0.1:${routeB.port}`;
    const switched = await fetch("http://api.example.test/five");
    await switched.text();
    expect(routeB.seen.map((entry) => entry.authority)).toEqual(["api.example.test:80"]);
    expect(routeB.seen[0]?.auth).toBeUndefined();
    expect(routeA.seen.filter((entry) => entry.method === "CONNECT")).toHaveLength(1);
    expect(listCachedProxyRouteUrls().undici).toEqual([`http://127.0.0.1:${routeB.port}`]);
  });

  it("treats the managed proxy URL as proxy and drops route dispatchers on stop", async () => {
    const managedUrl = `http://127.0.0.1:${managed.port}`;
    process.env.OPENCLAW_PROXY_ROUTES = `example.test=${managedUrl}/`;
    const before = managed.seen.length;
    handle = await startProxy({ enabled: true, proxyUrl: managedUrl });
    await (await fetch("http://api.example.test/six")).text();
    expect(managed.seen.length).toBe(before + 1);
    expect(listCachedProxyRouteUrls().undici).toEqual([]);

    process.env.OPENCLAW_PROXY_ROUTES = `example.test=http://127.0.0.1:${routeB.port}`;
    await (await fetch("http://api.example.test/seven")).text();
    expect(listCachedProxyRouteUrls().undici).toHaveLength(1);
    await stopProxy(handle);
    handle = null;
    expect(listCachedProxyRouteUrls()).toEqual({ undici: [], node: [] });
  });
});

describe("explicit env-proxy dispatchers and Node env agents", () => {
  afterEach(() => {
    resetProxyRouteDispatchers();
    for (const key of Object.keys(process.env)) {
      if (!(key in savedEnv)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, savedEnv);
  });

  it("swap the managed proxy hop for the route URL", async () => {
    const managedUrl = `http://127.0.0.1:${managed.port}`;
    Object.assign(process.env, {
      OPENCLAW_PROXY_ACTIVE: "1",
      HTTP_PROXY: managedUrl,
      HTTPS_PROXY: managedUrl,
      NO_PROXY: "",
      OPENCLAW_PROXY_ROUTES: `example.test=http://127.0.0.1:${routeB.port}`,
    });
    delete process.env.http_proxy;
    delete process.env.https_proxy;
    delete process.env.no_proxy;
    const before = { managed: managed.seen.length, route: routeB.seen.length };
    const dispatcher = createHttp1EnvHttpProxyAgent();
    const { fetch: undiciFetch } = loadUndiciRuntimeDeps();
    await (await undiciFetch("http://api.example.test/eight", { dispatcher })).text();
    await (await undiciFetch("http://plain.test/nine", { dispatcher })).text();
    await dispatcher.close();
    expect(routeB.seen.slice(before.route).map((entry) => entry.authority)).toEqual([
      "api.example.test:80",
    ]);
    expect(managed.seen.slice(before.managed).map((entry) => entry.authority)).toEqual([
      "plain.test:80",
    ]);

    expect(resolveEnvNodeProxyUrlForTarget("wss://api.example.test/socket")?.href).toBe(
      `http://127.0.0.1:${routeB.port}/`,
    );
    expect(resolveEnvNodeProxyUrlForTarget("https://plain.test/")?.href).toBe(`${managedUrl}/`);
    process.env.OPENCLAW_PROXY_ROUTES = "example.test=direct";
    expect(resolveEnvNodeProxyUrlForTarget("https://api.example.test/")).toBeUndefined();
  });

  it("caches one dispatcher per URL and closes those a rule change removed", () => {
    process.env.OPENCLAW_PROXY_ROUTES = "a.test=http://p:1;b.test=http://q:2";
    const close = vi.fn();
    const create = vi.fn(() => ({ close }));
    const first = getProxyRouteUndiciDispatcher("http://p:1", create);
    expect(getProxyRouteUndiciDispatcher("http://p:1", create)).toBe(first);
    getProxyRouteUndiciDispatcher("http://q:2", create);
    expect(create).toHaveBeenCalledTimes(2);
    process.env.OPENCLAW_PROXY_ROUTES = "a.test=http://p:1";
    getProxyRouteUndiciDispatcher("http://p:1", create);
    expect(close).toHaveBeenCalledTimes(1);
    expect(listCachedProxyRouteUrls().undici).toEqual(["http://p:1"]);
  });
});

describe("nodeRequestTargetUrl", () => {
  it("reads URL, options and both", () => {
    expect(nodeRequestTargetUrl(["https://a.example/x"], "http")?.href).toBe("https://a.example/");
    expect(nodeRequestTargetUrl([{ host: "b.example:8443", port: 8443 }], "https")?.href).toBe(
      "https://b.example:8443/",
    );
    expect(
      nodeRequestTargetUrl([{ hostname: "c.example", protocol: "http:" }, () => {}], "https")?.href,
    ).toBe("http://c.example/");
    expect(
      nodeRequestTargetUrl(["http://d.example/", { hostname: "e.example" }], "http")?.href,
    ).toBe("http://e.example/");
    expect(nodeRequestTargetUrl([{ hostname: "::1" }], "http")?.hostname).toBe("[::1]");
    expect(nodeRequestTargetUrl([{}], "http")).toBeUndefined();
  });
});
