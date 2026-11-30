// Fork (F110): OPENCLAW_MODEL_PROXY through the real model fetch, guarded fetch and Proxyline.
import { once } from "node:events";
import http from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { startProxy, stopProxy, type ProxyHandle } from "../infra/net/proxy/proxy-lifecycle.js";
import type { Model } from "../llm/types.js";
import { attachModelProviderRequestTransport } from "./provider-request-config.js";
import { closeProviderTransportDispatcherPool } from "./provider-transport-dispatcher-pool.js";
import { buildGuardedModelFetch } from "./provider-transport-fetch.js";
import { makeProviderModelFixture } from "./test-helpers/provider-model-fixture.js";

type Proxy = { port: number; seen: string[] };
const servers: http.Server[] = [];
const sockets = new Set<Duplex>();
const track = (socket: Duplex) => {
  sockets.add(socket);
  socket.once("close", () => sockets.delete(socket));
};

async function listen(server: http.Server): Promise<number> {
  servers.push(server);
  server.on("connection", track);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as net.AddressInfo).port;
}

let originPort: number;
let managed: Proxy;
let a: Proxy;
let b: Proxy;
let handle: ProxyHandle | null = null;
const savedEnv = { ...process.env };

async function startFakeProxy(): Promise<Proxy> {
  const seen: string[] = [];
  const server = http.createServer();
  server.on("connect", (req, socket: net.Socket, head) => {
    track(socket);
    seen.push(req.url ?? "");
    const upstream = net.connect(originPort, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 OK\r\n\r\n");
      if (head.length) {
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

beforeAll(async () => {
  // Slow SSE, so concurrent streams overlap.
  originPort = await listen(
    http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      let n = 0;
      const timer = setInterval(() => {
        res.write(`data: {"n":${n}}\n\n`);
        if (++n === 4) {
          clearInterval(timer);
          res.end("data: [DONE]\n\n");
        }
      }, 15);
    }),
  );
  [managed, a, b] = [await startFakeProxy(), await startFakeProxy(), await startFakeProxy()];
});

afterEach(async () => {
  await closeProviderTransportDispatcherPool();
  await stopProxy(handle);
  handle = null;
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) {
      delete process.env[key];
    }
  }
  Object.assign(process.env, savedEnv);
  for (const proxy of [managed, a, b]) {
    proxy.seen.length = 0;
  }
});

afterAll(async () => {
  for (const socket of sockets) {
    socket.destroy();
  }
  await Promise.all(
    servers.map(async (server) => {
      server.close();
      await once(server, "close");
    }),
  );
});

const model = (id: string, provider = "prov", baseUrl = "http://api.example.test/v1"): Model =>
  makeProviderModelFixture<"openai-responses">({ id, provider, api: "openai-responses", baseUrl });
const proxyUrl = (proxy: Proxy, auth = "") => `http://${auth}127.0.0.1:${proxy.port}`;
const ask = async (m: Model) =>
  await (
    await buildGuardedModelFetch(m)(`${m.baseUrl}/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"stream":true}',
    })
  ).text();
const counts = () => [managed.seen.length, a.seen.length, b.seen.length];

async function activate(rules: string, routes = "*=proxy") {
  process.env.OPENCLAW_MODEL_PROXY = rules;
  process.env.OPENCLAW_PROXY_ROUTES = routes;
  handle = await startProxy({ enabled: true, proxyUrl: proxyUrl(managed) });
}

it("streams two models of one provider and host through different proxies, concurrently", async () => {
  await activate(`prov/one=${proxyUrl(a, "u:p@")};prov/two=${proxyUrl(b)}`);
  const texts = await Promise.all(
    [model("one"), model("two"), model("one"), model("three"), model("two")].map(ask),
  );
  expect(texts.every((text) => text.includes('"n":3'))).toBe(true);
  const [viaManaged, viaA, viaB] = counts();
  expect(viaManaged).toBe(1);
  expect(viaA).toBeGreaterThan(0);
  expect(viaB).toBeGreaterThan(0);
});

it("switches proxies on fallback and on a hot change with one built fetch", async () => {
  await activate(`prov/one=${proxyUrl(a)};prov/two=${proxyUrl(b)}`);
  await ask(model("one"));
  expect(counts()).toEqual([0, 1, 0]);
  await ask(model("two"));
  expect(counts()).toEqual([0, 1, 1]);
  const fetchOne = buildGuardedModelFetch(model("one"));
  process.env.OPENCLAW_MODEL_PROXY = `prov/one=proxy`;
  await (await fetchOne("http://api.example.test/v1/x")).text();
  expect(counts()).toEqual([1, 1, 1]);
});

it("beats the site route and models.providers.*.request.proxy", async () => {
  await activate(`prov/one=${proxyUrl(a)}`, `example.test=${proxyUrl(b)}`);
  const configured = attachModelProviderRequestTransport(model("one"), {
    proxy: { mode: "explicit-proxy", url: proxyUrl(managed) },
  });
  await ask(configured);
  await ask(model("other"));
  expect(counts()).toEqual([0, 1, 1]);
});

it("direct skips every proxy; loopback models ignore rules; a broken rule stays proxied", async () => {
  await activate(`prov/one=direct;local/*=${proxyUrl(a)};prov/bad=ftp://x`, "*=direct");
  await expect(ask(model("one", "prov", "http://no-such-host.invalid/v1"))).rejects.toThrow();
  await ask(model("m", "local", `http://127.0.0.1:${originPort}/v1`));
  expect(counts()).toEqual([0, 0, 0]);
  await ask(model("bad"));
  expect(counts()).toEqual([1, 0, 0]);
});
