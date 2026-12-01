import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAutoCleanupTempDirTracker } from "../../test/helpers/temp-dir.js";
import {
  clearRuntimeConfigSnapshot,
  setRuntimeConfigSnapshot,
} from "../config/runtime-snapshot.js";
import { resolvePreferredOpenClawTmpDir } from "../infra/tmp-openclaw-dir.js";
import { handleControlUiAssistantMediaRequest } from "./control-ui.js";
import { makeMockHttpResponse } from "./test-http-response.js";

// Fork (F111): the folder of a chat attachment opens through the route that reads it.
const openPath = vi.hoisted(() => vi.fn<(command: unknown) => Promise<void>>(async () => {}));
vi.mock("./server-methods/open-path.js", () => ({
  execOpenPath: openPath,
  resolveOpenPathCommand: (target: string) => target,
}));

const tempDirs = useAutoCleanupTempDirTracker(afterEach);
beforeEach(() => setRuntimeConfigSnapshot({}));
afterEach(() => {
  clearRuntimeConfigSnapshot();
  openPath.mockClear();
});

async function request(source: string, opts: { method?: string; query?: string } = {}) {
  const { res, end } = makeMockHttpResponse();
  res.req.url = `/__openclaw__/assistant-media?meta=1&reveal=1&source=${encodeURIComponent(source)}${opts.query ?? ""}`;
  res.req.method = opts.method ?? "POST";
  if (!opts.query) {
    res.req.headers.authorization = "Bearer test-token";
  }
  Object.defineProperty(res.req.socket, "remoteAddress", { value: "127.0.0.1" });
  const handled = await handleControlUiAssistantMediaRequest(res.req, res, {
    auth: { mode: "token", token: "test-token", allowTailscale: false },
  });
  return { handled, status: res.statusCode, body: String(end.mock.calls[0]?.[0] ?? "") };
}

async function file(name: string) {
  const root = await fs.realpath(tempDirs.make("ui-reveal-", resolvePreferredOpenClawTmpDir()));
  const filePath = path.join(root, name);
  await fs.writeFile(filePath, "%PDF-1.4\n");
  return { root, filePath };
}

it.each(["report.pdf", "note.docx", "voice.mp3", "data.bin"])(
  "opens the folder of %s",
  async (name) => {
    const { root, filePath } = await file(name);
    const response = await request(filePath);
    expect(response).toMatchObject({ handled: true, status: 200 });
    expect(JSON.parse(response.body)).toEqual({ ok: true });
    expect(openPath).toHaveBeenCalledExactlyOnceWith(root);
  },
);

it("opens nothing for a GET, a token in the URL, a missing file or one outside the folders", async () => {
  const { root, filePath } = await file("report.pdf");
  await request(filePath, { method: "GET" });
  await request(filePath, { query: "&token=test-token" });
  expect((await request(path.join(root, "absent.pdf"))).status).not.toBe(200);
  expect((await request("/etc/hostname")).status).not.toBe(200);
  expect(openPath).not.toHaveBeenCalled();
});
