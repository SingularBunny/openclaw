import { once } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAgentRegistry, createFileSessionStore } from "acpx/runtime";
import { listDirectoryTreeStrict } from "openclaw/plugin-sdk/file-access-runtime";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  isSameAgentCommand,
  proxyFreeCommand,
  stripCommandProxyEnv,
} from "./model-proxy-relay-fork.js";
import { promptJson as prompt, withProcessRuntime } from "./runtime-process.test-support.js";

const script = fileURLToPath(new URL("../test/fixtures/proxy-probe-agent.mjs", import.meta.url));
const closers: (() => unknown)[] = [];

async function fakeProxy(name: string) {
  const sockets = new Set<net.Socket>();
  const server = http.createServer();
  server.on("connect", (_req, socket: net.Socket) => {
    socket.on("error", () => undefined);
    socket.write("HTTP/1.1 200 OK\r\n\r\n");
    socket.on("data", (chunk) => socket.write(`${name}:${chunk.toString()}`));
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  closers.push(() => {
    sockets.forEach((socket) => socket.destroy());
    server.close();
  });
  return `http://user:pw-${name}@127.0.0.1:${(server.address() as net.AddressInfo).port}`;
}

const session = (name: string) => ({
  sessionKey: `agent:main:acp:${name}`,
  agent: "probe",
  mode: "persistent" as const,
});

const registry = (agentProxy: string) =>
  createAgentRegistry({
    overrides: {
      probe: [
        "/usr/bin/env",
        "-u",
        "ALL_PROXY",
        `HTTPS_PROXY=${agentProxy}`,
        `https_proxy=${agentProxy}`,
        "NO_PROXY=localhost",
        process.execPath,
        script,
      ],
    },
  });

/** Every session record and fixture file under the test state. */
async function readState(root: string): Promise<string> {
  const texts: string[] = [];
  for (const entry of await listDirectoryTreeStrict(root)) {
    if (entry.dirent.isFile()) {
      texts.push(await fs.readFile(path.join(root, entry.relativePath), "utf8"));
    }
  }
  return texts.join("\n");
}

beforeEach(() => {
  vi.stubEnv("OPENCLAW_PROXY_ACTIVE", "1");
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const close of closers.splice(0)) {
    close();
  }
});

const posix = process.platform === "win32" ? it.skip : it;

posix("gives each model of one agent process its own proxy, live and after a restart", async () => {
  const [alpha, beta, agent] = [
    await fakeProxy("alpha"),
    await fakeProxy("beta"),
    await fakeProxy("agent"),
  ];
  vi.stubEnv("OPENCLAW_MODEL_PROXY", `acp:probe/alpha=${alpha};acp:probe/beta=${beta}`);
  await withProcessRuntime(
    "acpx-model-proxy",
    async ({ runtime, state, create }) => {
      const handle = await runtime.ensureSession(session("switch"));
      const first = await prompt(runtime, handle, "one");
      expect(first.reply).toBe("alpha:one");
      expect((await prompt(runtime, handle, "held")).reply).toBe("alpha:held");
      await runtime.setConfigOption({ handle, key: "model", value: "beta" });
      // The kept connection of the previous model is gone; the process is the same.
      expect((await prompt(runtime, handle, "held", "held-2")).reply).toBe("closed");
      const second = await prompt(runtime, handle, "two");
      expect(second).toMatchObject({ reply: "beta:two", pid: first.pid });
      // A rule change applies to the next turn; without a model rule the agent's own proxy is used.
      vi.stubEnv("OPENCLAW_MODEL_PROXY", `acp:probe/alpha=${alpha}`);
      expect((await prompt(runtime, handle, "three")).reply).toBe("agent:three");

      const other = await runtime.ensureSession(session("other"));
      const replies = await Promise.all([
        prompt(runtime, handle, "four"),
        prompt(runtime, other, "five"),
      ]);
      expect(replies.map((entry) => entry.reply)).toEqual(["agent:four", "alpha:five"]);

      const stored = await readState(state.root);
      expect(stored).not.toContain("openclaw:");
      expect(stored).not.toMatch(/pw-(?:alpha|beta)/);
      const record = await createFileSessionStore({ stateDir: state.root }).load(
        handle.acpxRecordId!,
      );
      expect(record?.agentArgv).toEqual(registry(agent).resolve("probe"));
      expect(record?.acpx?.session_options?.env).toBeUndefined();

      await runtime.shutdown();
      const restarted = create({
        sessionStore: createFileSessionStore({ stateDir: state.root }),
      });
      const resumed = await restarted.ensureSession(session("switch"));
      expect(resumed.backendSessionId).toBe(handle.backendSessionId);
      vi.stubEnv("OPENCLAW_MODEL_PROXY", `acp:probe/*=${alpha};acp:probe/beta=${beta}`);
      const after = await prompt(restarted, resumed, "six");
      expect(after.reply).toBe("beta:six");
      expect(after.history).toEqual(["one", "held", "held", "two", "three", "four", "six"]);
      await restarted.close({ handle: resumed, reason: "test" });
      expect(await readState(state.root)).not.toContain("openclaw:");
    },
    async ({ root }) => ({
      agentRegistry: registry(agent),
      sessionStore: createFileSessionStore({ stateDir: root }),
      timeoutMs: 15_000,
    }),
  );
});

posix("resumes with and without the relay when rules come and go between gateways", async () => {
  const [alpha, agent] = [await fakeProxy("alpha"), await fakeProxy("agent")];
  await withProcessRuntime(
    "acpx-model-proxy-off",
    async ({ runtime, state, create }) => {
      const restart = () =>
        create({ sessionStore: createFileSessionStore({ stateDir: state.root }) });
      const handle = await runtime.ensureSession(session("toggle"));
      expect((await prompt(runtime, handle, "plain")).reply).toBe("agent:plain");
      // A session that runs without a relay keeps its process and its proxy.
      vi.stubEnv("OPENCLAW_MODEL_PROXY", `acp:probe/alpha=${alpha}`);
      await runtime.ensureSession(session("toggle"));
      expect((await prompt(runtime, handle, "still")).reply).toBe("agent:still");
      await runtime.shutdown();

      const on = restart();
      const resumed = await on.ensureSession(session("toggle"));
      expect(resumed.backendSessionId).toBe(handle.backendSessionId);
      expect((await prompt(on, resumed, "ruled")).reply).toBe("alpha:ruled");
      await on.shutdown();

      // A turn can come before ensureSession on a restored handle.
      const direct = restart();
      expect((await prompt(direct, resumed, "restored")).reply).toBe("alpha:restored");
      await direct.shutdown();

      // The managed proxy off: the configured command as it is.
      vi.stubEnv("OPENCLAW_PROXY_ACTIVE", "");
      const off = restart();
      const last = await off.ensureSession(session("toggle"));
      expect(last.backendSessionId).toBe(handle.backendSessionId);
      const reply = await prompt(off, last, "off");
      expect(reply.reply).toBe("agent:off");
      expect(reply.history).toEqual(["plain", "still", "ruled", "restored", "off"]);
    },
    async ({ root }) => ({
      agentRegistry: registry(agent),
      sessionStore: createFileSessionStore({ stateDir: root }),
      timeoutMs: 15_000,
    }),
  );
});

const envCommand = (proxyEnv: string[], ...tail: string[]) => [
  "/usr/bin/env",
  "-u",
  "ALL_PROXY",
  ...proxyEnv,
  process.execPath,
  script,
  ...tail,
];
const ON = ["HTTPS_PROXY=http://127.0.0.1:9", "no_proxy=localhost"];
const OFF = ["_HTTPS_PROXY=http://127.0.0.1:9", "_no_proxy=localhost"];
const MOVED = ["HTTPS_PROXY=http://127.0.0.1:8", "no_proxy=localhost"];

/** A registry whose command can change while the runtime lives. */
function changing(first: string[]) {
  const state = { command: first };
  return { state, registry: { resolve: () => state.command, list: () => ["probe"] } };
}

posix("resumes the same conversation after the proxy is turned off, on and moved", async () => {
  const { state: agent, registry: agentRegistry } = changing(envCommand(ON));
  await withProcessRuntime(
    "acpx-proxy-switch",
    async ({ runtime, state, create }) => {
      const load = (id: string) => createFileSessionStore({ stateDir: state.root }).load(id);
      let current = runtime;
      const first = await current.ensureSession(session("chat"));
      let last = await prompt(current, first, "m0");
      expect(last.proxy).toBe("http://127.0.0.1:9");
      const steps = [
        ["off", OFF, null],
        ["on", ON, "http://127.0.0.1:9"],
        ["moved", MOVED, "http://127.0.0.1:8"],
      ] as const;
      for (const ensured of [true, false]) {
        for (const [name, proxyEnv, proxy] of steps) {
          // A config change reloads the plugin: a new runtime, with or without ensureSession.
          await current.shutdown();
          agent.command = envCommand([...proxyEnv]);
          current = create({ sessionStore: createFileSessionStore({ stateDir: state.root }) });
          const handle = ensured ? await current.ensureSession(session("chat")) : first;
          expect(handle.backendSessionId).toBe(first.backendSessionId);
          const turn = await prompt(current, handle, `${name}-${ensured}`);
          expect(turn.proxy).toBe(proxy);
          expect(turn.pid).not.toBe(last.pid);
          expect(turn.history).toEqual([...last.history, `${name}-${ensured}`]);
          expect((await load(first.acpxRecordId!))?.agentArgv).toEqual(agent.command);
          last = turn;
        }
      }
      // The same runtime: the running process is replaced, the conversation stays.
      agent.command = envCommand(OFF);
      const replaced = await current.ensureSession(session("chat"));
      expect(replaced.backendSessionId).toBe(first.backendSessionId);
      const turn = await prompt(current, replaced, "live-off");
      expect(turn).toMatchObject({ proxy: null, history: [...last.history, "live-off"] });
      expect(turn.pid).not.toBe(last.pid);
      const same = await current.ensureSession(session("chat"));
      expect((await prompt(current, same, "warm")).pid).toBe(turn.pid);
      // A real change is another agent command: a new conversation.
      await current.shutdown();
      agent.command = envCommand(OFF, "--other");
      current = create({ sessionStore: createFileSessionStore({ stateDir: state.root }) });
      const other = await current.ensureSession(session("chat"));
      expect(other.backendSessionId).not.toBe(first.backendSessionId);
      expect((await prompt(current, other, "fresh")).history).toEqual(["fresh"]);
    },
    async ({ root }) => ({
      agentRegistry,
      sessionStore: createFileSessionStore({ stateDir: root }),
      timeoutMs: 15_000,
    }),
  );
});

it("compares agent commands without their proxy settings", () => {
  const junie = ["junie", "--acp=true"];
  const same: [string[], string[]][] = [
    [envCommand(ON), envCommand(OFF)],
    [envCommand(ON), envCommand(MOVED)],
    [["env", "-u", "_ALL_PROXY", "-uhttp_proxy", "--unset=no_proxy", ...junie], junie],
    [
      ["/x/junie-via-pool", "--no-proxy", "--junie", "j"],
      ["/x/junie-via-pool", "--junie", "j"],
    ],
    [
      ["/usr/bin/env", "X=1", "https_proxy=a", ...junie],
      ["/usr/bin/env", "X=1", ...junie],
    ],
  ];
  for (const [left, right] of same) {
    expect(proxyFreeCommand(left)).toEqual(proxyFreeCommand(right));
    expect(isSameAgentCommand(left, right) && isSameAgentCommand(right, left)).toBe(true);
  }
  const different: [string[], string[]][] = [
    [envCommand(ON), [...envCommand(ON).slice(0, -1), "other.mjs"]],
    [
      ["env", "X=1", ...junie],
      ["env", "X=2", ...junie],
    ],
    [["env", "-u", "HOME", ...junie], junie],
    [["env", "__HTTPS_PROXY=a", ...junie], junie],
    [
      ["junie", "HTTPS_PROXY=a"],
      ["junie", "HTTPS_PROXY=b"],
    ],
    [
      ["junie", "--no-proxy"],
      ["other", "--no-proxy"],
    ],
    [
      ["/y/junie-via-pool", "--junie", "j"],
      ["/x/junie-via-pool", "--junie", "j"],
    ],
  ];
  for (const [left, right] of different) {
    expect(isSameAgentCommand(left, right)).toBe(false);
  }
});

it("takes only the proxy variables out of an env command", () => {
  expect(
    stripCommandProxyEnv([
      "/usr/bin/env",
      "-u",
      "ALL_PROXY",
      "-u",
      "OTHER",
      "HTTPS_PROXY=http://h:1",
      "no_proxy=a,b",
      "_HTTP_PROXY=http://kept:1",
      "X=1",
      "junie",
      "HTTPS_PROXY=not-an-assignment",
    ]),
  ).toEqual({
    command: [
      "/usr/bin/env",
      "-u",
      "OTHER",
      "_HTTP_PROXY=http://kept:1",
      "X=1",
      "junie",
      "HTTPS_PROXY=not-an-assignment",
    ],
    proxyUrl: "http://h:1",
    noProxy: "a,b",
    ignoresEnvironment: false,
  });
  expect(stripCommandProxyEnv(["junie", "HTTPS_PROXY=x"]).command).toEqual([
    "junie",
    "HTTPS_PROXY=x",
  ]);
  expect(stripCommandProxyEnv(["env", "-i", "junie"]).ignoresEnvironment).toBe(true);
});
