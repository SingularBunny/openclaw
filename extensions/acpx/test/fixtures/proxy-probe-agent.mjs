#!/usr/bin/env node
// Synthetic ACP peer whose one process serves two models and reaches its backend through the proxy
// environment it was started with: "send" opens a connection, "held" uses the one opened before.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { AgentSideConnection, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";

const sessions = new Map();
const file = (id) => path.join(process.cwd(), `probe-${id}.json`);
const save = (id) => fs.writeFileSync(file(id), JSON.stringify(sessions.get(id)));
const configOptions = (state) => [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: state.model,
    options: ["alpha", "beta"].map((value) => ({ value, name: value.toUpperCase() })),
  },
];

let held;
async function connect() {
  const url = new URL(process.env.HTTPS_PROXY);
  const socket = net.connect(Number(url.port), url.hostname);
  socket.on("error", () => {});
  const auth = Buffer.from(
    `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`,
  ).toString("base64");
  socket.write(
    `CONNECT api.test:443 HTTP/1.1\r\nHost: api.test:443\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`,
  );
  const [head] = await once(socket, "data");
  if (!head.toString().includes(" 200")) throw new Error(head.toString().split("\r\n")[0]);
  return socket;
}
async function probe(text) {
  if (text === "held") {
    if (!held || held.destroyed || held.readableEnded) return "closed";
  } else {
    held = await connect();
  }
  held.write(text);
  const [reply] = await Promise.race([
    once(held, "data"),
    once(held, "close").then(() => ["closed"]),
  ]);
  return reply.toString();
}

const connection = new AgentSideConnection(
  (client) => ({
    async initialize() {
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true },
        authMethods: [],
      };
    },
    async newSession() {
      const sessionId = randomUUID();
      sessions.set(sessionId, { model: "alpha", history: [] });
      save(sessionId);
      return { sessionId, configOptions: configOptions(sessions.get(sessionId)) };
    },
    async loadSession({ sessionId }) {
      sessions.set(sessionId, JSON.parse(fs.readFileSync(file(sessionId), "utf8")));
      return { configOptions: configOptions(sessions.get(sessionId)) };
    },
    async setSessionConfigOption({ sessionId, value }) {
      sessions.get(sessionId).model = value;
      save(sessionId);
      return { configOptions: configOptions(sessions.get(sessionId)) };
    },
    async prompt({ sessionId, prompt }) {
      const text = prompt.find((part) => part.type === "text").text;
      const state = sessions.get(sessionId);
      state.history.push(text);
      save(sessionId);
      const reply = await probe(text).catch((error) => `error ${error.message}`);
      await client.sessionUpdate({
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text: JSON.stringify({
              reply,
              pid: process.pid,
              // Without its credential: replies are stored.
              proxy: process.env.HTTPS_PROXY ? new URL(process.env.HTTPS_PROXY).origin : null,
              history: state.history,
            }),
          },
        },
      });
      return { stopReason: "end_turn" };
    },
    async cancel() {},
  }),
  ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)),
);
void connection;
