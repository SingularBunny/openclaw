import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withTempHome } from "../config/home-env.test-harness.js";
import {
  clearRuntimeConfigSnapshot,
  setRuntimeConfigSnapshot,
} from "../config/runtime-snapshot.js";
import { hasForkFeature } from "../infra/fork-features.js";
import { CHAT_UPLOAD_MIME } from "../shared/chat-upload.js";
import { parseMessageWithAttachments } from "./chat-attachments.js";
import { handleControlUiAssistantMediaRequest } from "./control-ui.js";
import { makeMockHttpResponse } from "./test-http-response.js";

beforeEach(() => setRuntimeConfigSnapshot({}));
afterEach(() => {
  clearRuntimeConfigSnapshot();
  delete process.env.OPENCLAW_CHAT_UPLOAD_MAX_MB;
});

async function upload(
  body: Buffer,
  name: string,
  type: string,
  token: string | null = "test-token",
) {
  const { res, end } = makeMockHttpResponse();
  const req = Object.assign(Readable.from([body]), res.req, {
    url: `/__openclaw__/assistant-media?upload=1&filename=${encodeURIComponent(name)}`,
    method: "POST",
    headers: {
      "content-type": type,
      "content-length": String(body.length),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
  Object.defineProperty(req, "socket", { value: res.req.socket });
  Object.defineProperty(res.req.socket, "remoteAddress", { value: "127.0.0.1" });
  const handled = await handleControlUiAssistantMediaRequest(req as never, res, {
    auth: { mode: "token", token: "test-token", allowTailscale: false },
  });
  const text = String(end.mock.calls[0]?.[0] ?? "");
  return { handled, status: res.statusCode, body: text ? JSON.parse(text) : undefined };
}

const reference = (id: string, fileName: string) => ({
  type: "file",
  mimeType: CHAT_UPLOAD_MIME,
  fileName,
  content: Buffer.from(id).toString("base64"),
});

describe("chat upload", () => {
  it("is announced to plugins as a fork feature", () => {
    expect(hasForkFeature("chat-upload")).toBe(true);
  });

  it("streams a file past every attachment limit to disk and hands the model a path", async () => {
    await withTempHome("chat-upload-", async () => {
      const bytes = randomBytes(30 * 1024 * 1024);
      const sent = await upload(bytes, "архив.bin", "application/octet-stream");
      expect(sent).toMatchObject({ handled: true, status: 200, body: { sizeBytes: bytes.length } });
      const parsed = await parseMessageWithAttachments(
        "look",
        [reference(sent.body.id, "архив.bin")],
        { maxBytes: 1024 },
      );
      expect(parsed.images).toEqual([]);
      expect(parsed.message).toContain(`[media attached: media://inbound/${sent.body.id}]`);
      const [ref] = parsed.offloadedRefs;
      expect(ref).toMatchObject({ label: "архив.bin", sizeBytes: bytes.length });
      expect((await fs.readFile(ref!.path)).equals(bytes)).toBe(true);
    });
  });

  it("keeps a large image out of the model request", async () => {
    await withTempHome("chat-upload-", async () => {
      const png = Buffer.concat([
        Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
        randomBytes(7 * 1024 * 1024),
      ]);
      const sent = await upload(png, "scan.png", "image/png");
      const parsed = await parseMessageWithAttachments(
        "",
        [reference(sent.body.id, "scan.png")],
        {},
      );
      expect(parsed.images).toEqual([]);
      expect(parsed.offloadedRefs[0]?.mimeType).toBe("application/octet-stream");
    });
  });

  it("refuses a missing token, a file over the configured limit and a foreign reference", async () => {
    await withTempHome("chat-upload-", async () => {
      const bytes = randomBytes(2 * 1024 * 1024);
      expect((await upload(bytes, "a.bin", "application/octet-stream", null)).status).toBe(401);
      process.env.OPENCLAW_CHAT_UPLOAD_MAX_MB = "1";
      const refused = await upload(bytes, "a.bin", "application/octet-stream");
      expect(refused.status).toBe(413);
      expect(refused.body.error).toContain("1 MB");
      for (const id of ["../../openclaw.json", "nope", "a/b", ""]) {
        await expect(parseMessageWithAttachments("x", [reference(id, "a")], {})).rejects.toThrow(
          /attach it again|empty payload/,
        );
      }
    });
  });
});
