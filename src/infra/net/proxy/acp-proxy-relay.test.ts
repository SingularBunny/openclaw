import { once } from "node:events";
import http from "node:http";
import net from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  hasAcpModelProxyRules,
  startAcpProxyRelay,
  type AcpProxyRelay,
} from "./acp-proxy-relay.js";

type FakeProxy = { url: string; targets: string[]; auth: (string | undefined)[]; refuse?: boolean };

const cleanups: (() => unknown)[] = [];
const ENV_KEYS = ["OPENCLAW_PROXY_ACTIVE", "OPENCLAW_MODEL_PROXY", "HTTP_PROXY", "HTTPS_PROXY"];
let saved: Record<string, string | undefined>;

async function listen(server: net.Server): Promise<number> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  );
  return (server.address() as net.AddressInfo).port;
}

/** A proxy that answers for every target itself, so no name is ever resolved. */
async function fakeProxy(name: string, credentials = ""): Promise<FakeProxy> {
  const proxy: FakeProxy = { url: "", targets: [], auth: [] };
  const sockets = new Set<net.Socket>();
  const server = http.createServer((req, res) => {
    proxy.targets.push(`${req.method} ${req.url}`);
    proxy.auth.push(req.headers["proxy-authorization"]);
    res.end(`${name}:${req.headers["connection"]}`);
  });
  server.on("connect", (req, socket: net.Socket) => {
    proxy.targets.push(req.url!);
    proxy.auth.push(req.headers["proxy-authorization"]);
    if (proxy.refuse) {
      socket.end("HTTP/1.1 407 Nope\r\n\r\n");
      return;
    }
    socket.on("error", () => undefined);
    socket.write("HTTP/1.1 200 OK\r\n\r\n");
    socket.on("data", (chunk) => socket.write(`${name}:${chunk.toString()}`));
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  const port = await listen(server);
  cleanups.push(() => sockets.forEach((socket) => socket.destroy()));
  proxy.url = `http://${credentials}127.0.0.1:${port}`;
  return proxy;
}

function relayOf(started: AcpProxyRelay) {
  const url = new URL(started.env.HTTPS_PROXY!);
  const auth = `Basic ${Buffer.from(`${url.username}:${url.password}`).toString("base64")}`;
  return { port: Number(url.port), auth, secret: url.password };
}

async function open(started: AcpProxyRelay, target: string, auth?: string | null) {
  const { port, auth: own } = relayOf(started);
  const socket = net.connect(port, "127.0.0.1");
  socket.on("error", () => undefined);
  cleanups.push(() => socket.destroy());
  const header = auth === null ? "" : `Proxy-Authorization: ${auth ?? own}\r\n`;
  socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${header}\r\n`);
  const [head] = (await once(socket, "data")) as [Buffer];
  return { socket, status: head.toString().split("\r\n")[0] };
}

async function echo(socket: net.Socket, text: string): Promise<string> {
  socket.write(text);
  const [chunk] = (await once(socket, "data")) as [Buffer];
  return chunk.toString();
}

async function relay(model: () => string | undefined, agentProxyUrl?: string) {
  const started = await startAcpProxyRelay({
    agent: "Junie",
    getModelId: model,
    getAgentProxyUrl: () => agentProxyUrl,
    noProxy: "internal.test, localhost",
  });
  cleanups.push(() => started.close());
  return started;
}

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) {
    delete process.env[key];
  }
  process.env.OPENCLAW_PROXY_ACTIVE = "1";
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup();
  }
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = saved[key];
    }
  }
});

describe("ACP proxy relay", () => {
  it("routes each new connection by the session's current model and closes the old route", async () => {
    const one = await fakeProxy("one", "u:p%3Bw@");
    const two = await fakeProxy("two");
    process.env.OPENCLAW_MODEL_PROXY = `acp:junie/gemini=${one.url};acp:junie/claude:x=${two.url}`;
    let model = "Gemini";
    const r = await relay(() => model);
    const first = await open(r, "api.test:443");
    expect(first.status).toContain("200");
    expect(await echo(first.socket, "hi")).toBe("one:hi");
    expect(one.auth).toEqual([`Basic ${Buffer.from("u:p;w").toString("base64")}`]);
    r.sync();
    expect(await echo(first.socket, "again")).toBe("one:again");
    model = "claude:x";
    const closed = once(first.socket, "close");
    r.sync();
    await closed;
    const second = await open(r, "api.test:443");
    expect(await echo(second.socket, "hi")).toBe("two:hi");
    expect(two.auth).toEqual([undefined]);
  });

  it("keeps concurrent sessions apart and follows a hot rule change", async () => {
    const one = await fakeProxy("one");
    const two = await fakeProxy("two");
    process.env.OPENCLAW_MODEL_PROXY = `acp:junie/a=${one.url};acp:junie/b=${two.url}`;
    const [ra, rb] = [await relay(() => "a"), await relay(() => "b")];
    const [a, b] = await Promise.all([open(ra, "x.test:443"), open(rb, "x.test:443")]);
    expect(await Promise.all([echo(a.socket, "1"), echo(b.socket, "2")])).toEqual([
      "one:1",
      "two:2",
    ]);
    expect((await open(ra, "x.test:443", relayOf(rb).auth)).status).toContain("407");
    process.env.OPENCLAW_MODEL_PROXY = `acp:junie/*=${two.url}`;
    const closed = once(a.socket, "close");
    ra.sync();
    rb.sync();
    await closed;
    expect(await echo((await open(ra, "x.test:443")).socket, "3")).toBe("two:3");
    expect(await echo(b.socket, "4")).toBe("two:4");
  });

  it("falls back to the agent's own proxy, then the managed proxy, never to direct", async () => {
    const agent = await fakeProxy("agent");
    const managed = await fakeProxy("managed");
    process.env.HTTPS_PROXY = managed.url;
    process.env.OPENCLAW_MODEL_PROXY = `acp:junie/broken=ftp://nope;acp:junie/managed=proxy`;
    let model: string | undefined = "other";
    const own = await relay(() => model, agent.url);
    expect(await echo((await open(own, "x.test:443")).socket, "1")).toBe("agent:1");
    for (const name of ["broken", "managed"]) {
      model = name;
      expect(await echo((await open(own, "x.test:443")).socket, "2")).toBe("managed:2");
    }
    model = undefined;
    const plain = await relay(() => model);
    expect(await echo((await open(plain, "x.test:443")).socket, "3")).toBe("managed:3");
    delete process.env.HTTPS_PROXY;
    expect((await open(plain, "x.test:443")).status).toContain("502");
    managed.refuse = true;
    process.env.HTTPS_PROXY = managed.url;
    expect((await open(plain, "x.test:443")).status).toContain("502");
  });

  it("connects directly with a direct rule, with the managed proxy off and to loopback", async () => {
    const proxy = await fakeProxy("proxy");
    const origin = await listen(net.createServer((socket) => socket.pipe(socket)));
    process.env.HTTPS_PROXY = proxy.url;
    process.env.OPENCLAW_MODEL_PROXY = `acp:junie/m=${proxy.url}`;
    const r = await relay(() => "m");
    expect(await echo((await open(r, `127.0.0.1:${origin}`)).socket, "loop")).toBe("loop");
    const routed = await open(r, "x.test:443");
    expect(await echo(routed.socket, "1")).toBe("proxy:1");
    delete process.env.OPENCLAW_PROXY_ACTIVE;
    expect(hasAcpModelProxyRules("junie")).toBe(false);
    const closed = once(routed.socket, "close");
    r.sync();
    await closed;
    expect(proxy.targets).toEqual(["x.test:443"]);
    process.env.OPENCLAW_PROXY_ACTIVE = "1";
    expect(hasAcpModelProxyRules("JUNIE")).toBe(true);
    expect(hasAcpModelProxyRules("claude")).toBe(false);
  });

  it("forwards plain http one request per connection without the relay credential", async () => {
    const proxy = await fakeProxy("proxy", "user:pw@");
    process.env.OPENCLAW_MODEL_PROXY = `acp:junie/m=${proxy.url}`;
    const r = await relay(() => "m");
    const { port, auth } = relayOf(r);
    const res = await new Promise<string>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          method: "POST",
          path: "http://plain.test/a?b=1",
          agent: false,
          headers: { Host: "plain.test", "Proxy-Authorization": auth },
        },
        (response) => {
          let text = "";
          response.on("data", (chunk) => (text += String(chunk)));
          response.on("end", () => resolve(text));
        },
      );
      req.on("error", reject);
      req.end("body");
    });
    expect(res).toBe("proxy:close");
    expect(proxy.targets).toEqual(["POST http://plain.test/a?b=1"]);
    expect(proxy.auth).toEqual([`Basic ${Buffer.from("user:pw").toString("base64")}`]);
  });

  it("rejects a missing or wrong credential and malformed requests", async () => {
    const r = await relay(() => "m");
    expect((await open(r, "x.test:443", null)).status).toContain("407");
    expect((await open(r, "x.test:443", "Basic bm9wZQ==")).status).toContain("407");
    expect((await open(r, "x.test")).status).toContain("400");
    expect((await open(r, "x.test:99999")).status).toContain("400");
  });

  it("gives the agent only its own address, both spellings, and keeps its direct hosts", async () => {
    process.env.OPENCLAW_MODEL_PROXY = "acp:junie/m=http://user:hunter2@proxy.test:1";
    const r = await relay(() => "m");
    expect(JSON.stringify(r.env)).not.toContain("hunter2");
    expect(r.env.https_proxy).toBe(r.env.HTTPS_PROXY);
    expect(r.env.NO_PROXY).toBe("localhost,127.0.0.1,::1,internal.test");
    expect(relayOf(r).secret).toHaveLength(64);
  });
});
