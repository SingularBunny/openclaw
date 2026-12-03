import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import {
  createFixture,
  prepareManagedSessionStore,
  usePreparedManagedImageState,
} from "./managed-image-attachments.test-support.js";
import { makeMockHttpResponse } from "./test-http-response.js";

// Fork (F111): a file the agent sent (managed outgoing media) opens its folder on the Gateway host.
const mocks = vi.hoisted(() => ({
  config: vi.fn<() => OpenClawConfig>(() => ({})),
  authorize: vi.fn(),
  scopes: vi.fn(),
  owner: vi.fn(),
  messages: vi.fn(),
  execOpenPath: vi.fn(async () => {}),
  controlUiAuth: vi.fn(),
}));
vi.mock("./http-auth-utils.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./http-auth-utils.js")>()),
  authorizeControlUiReadRequestOrReply: mocks.controlUiAuth,
}));
vi.mock("../config/config.js", () => ({ getRuntimeConfig: mocks.config }));
vi.mock("./http-utils.js", () => ({
  authorizeGatewayHttpRequestOrReply: mocks.authorize,
  resolveSharedSecretHttpOperatorScopes: mocks.scopes,
  resolveOpenAiCompatibleHttpSenderIsOwner: mocks.owner,
}));
vi.mock("./session-transcript-readers.js", () => ({
  readSessionMessagesMatchingIdAsync: mocks.messages,
  readSessionMessagesWithSourceAsync: vi.fn(),
}));
vi.mock("./server-methods/open-path.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./server-methods/open-path.js")>()),
  execOpenPath: mocks.execOpenPath,
}));

const { handleManagedOutgoingMediaHttpRequest, cleanupManagedOutgoingMediaRecords } =
  await import("./managed-image-attachments.js");

describe("open file location of a file the agent sent", () => {
  let stateDir: string;
  usePreparedManagedImageState({
    prefix: "managed-reveal-",
    bindState: (prepared) => {
      stateDir = prepared;
    },
    prepareSessionStore: async (prepared) => {
      await prepareManagedSessionStore(prepared);
    },
    cleanupRecords: cleanupManagedOutgoingMediaRecords,
    resetMocks: (prepared) => {
      vi.clearAllMocks();
      mocks.config.mockReturnValue({ session: { store: path.join(prepared, "sessions.sqlite") } });
    },
  });

  async function reveal(options: { owner: boolean; query?: string }) {
    const { attachmentId, sessionKey, originalPath } = await createFixture(stateDir, {
      filename: "claim.docx",
      contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    const url = `/api/chat/media/outgoing/${encodeURIComponent(sessionKey)}/${attachmentId}/full`;
    mocks.messages.mockResolvedValue([
      {
        role: "assistant",
        content: [{ type: "attachment", attachment: { url } }],
        __openclaw: { id: "msg-1" },
      },
    ]);
    // The browser holds no shared secret: the shared-secret route would answer 401 on its own.
    mocks.authorize.mockImplementation(async ({ res }: { res: { statusCode: number } }) => {
      res.statusCode = 401;
      return null;
    });
    // Its paired device is authorized the way the Control UI reads assistant media.
    mocks.controlUiAuth.mockResolvedValue({
      authMethod: "device-token",
      operatorScopes: options.owner ? ["operator.admin"] : ["operator.read"],
      assertCurrent: () => {},
      hasCurrentClientAuthority: () => true,
    });
    const { res, end } = makeMockHttpResponse();
    res.req.url = `${url}?${options.query ?? "reveal=1"}`;
    res.req.method = "POST";
    const handled = await handleManagedOutgoingMediaHttpRequest(res.req, res, {
      auth: { mode: "token", token: "t", allowTailscale: false },
      stateDir,
    });
    return { handled, res, body: String(end.mock.calls[0]?.[0] ?? ""), originalPath };
  }

  it("opens the folder for the owner's browser, which has no shared secret", async () => {
    const { handled, res, body, originalPath } = await reveal({ owner: true });
    expect(handled).toBe(true);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(body)).toEqual({ ok: true });
    expect(mocks.execOpenPath).toHaveBeenCalledOnce();
    expect(JSON.stringify(mocks.execOpenPath.mock.calls[0])).toContain(
      JSON.stringify(path.dirname(originalPath)).slice(1, -1),
    );
  });

  it("opens nothing for a reader who is not the owner", async () => {
    const { res } = await reveal({ owner: false });
    expect(res.statusCode).toBe(403);
    expect(mocks.execOpenPath).not.toHaveBeenCalled();
  });

  it("opens nothing through a download ticket", async () => {
    const { res } = await reveal({ owner: true, query: "reveal=1&mediaTicket=x" });
    expect(res.statusCode).toBe(404);
    expect(mocks.execOpenPath).not.toHaveBeenCalled();
  });
});
