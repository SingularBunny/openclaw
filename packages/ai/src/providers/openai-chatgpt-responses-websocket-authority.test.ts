import { expect, it } from "vitest";
import type { AiTransportHost } from "../host.js";
import {
  matchesCodexWebSocketAuthority,
  resolveCodexWebSocketAuthority,
} from "./openai-chatgpt-responses-websocket-authority.js";

// Fork (F110): two models with different proxy profiles never share a cached socket.
it("separates cached sockets by the request's network route", () => {
  const network: { route?: string } = {};
  const transportHost = { networkRouteIdentity: () => network.route } as AiTransportHost;
  const authority = () => {
    const resolved = resolveCodexWebSocketAuthority({
      transport: "auto",
      transportHost,
      baseUrl: undefined,
      headers: () => new Headers({ session_id: "s" }),
    });
    if (!resolved) {
      throw new Error("no authority");
    }
    return resolved;
  };
  const plain = authority();
  expect(matchesCodexWebSocketAuthority(plain, authority())).toBe(true);
  network.route = "hash-a";
  const viaA = authority();
  expect(matchesCodexWebSocketAuthority(plain, viaA)).toBe(false);
  expect(matchesCodexWebSocketAuthority(viaA, authority())).toBe(true);
});
