// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHAT_UPLOAD_MIME } from "../../../../../src/shared/chat-upload.js";
import type { ChatAttachment } from "../../../lib/chat/chat-types.ts";
import * as toast from "../../../lib/toast.ts";
import { buildChatApiAttachments } from "../attachment-api.ts";
import { chatAttachmentBatchBytes } from "./chat-attachment-admission.ts";
import { ChatAttachmentReadLifecycle } from "./chat-attachment-reads.ts";
import { appendChatAttachmentFiles } from "./chat-attachments.ts";

const MB = 1024 * 1024;
const limits = { maxBytes: 20 * MB, maxImageBytes: 6 * MB, maxBatchBytes: 100 * MB };
const sized = (name: string, size: number, type: string) => {
  const file = new File(["x"], name, { type });
  Object.defineProperty(file, "size", { value: size });
  return file;
};

type Reply = { status: number; response: unknown };
function stubUpload(reply: Reply) {
  const sent: { url: string; headers: Record<string, string>; body: unknown }[] = [];
  class FakeXhr extends EventTarget {
    upload = new EventTarget();
    headers: Record<string, string> = {};
    url = "";
    status = 0;
    response: unknown = null;
    responseType = "";
    open(_method: string, url: string) {
      this.url = url;
    }
    setRequestHeader(name: string, value: string) {
      this.headers[name] = value;
    }
    abort() {}
    send(body: unknown) {
      sent.push({ url: this.url, headers: this.headers, body });
      this.upload.dispatchEvent(
        Object.assign(new Event("progress"), { lengthComputable: true, loaded: 1, total: 2 }),
      );
      this.status = reply.status;
      this.response = reply.response;
      this.dispatchEvent(new Event("load"));
      this.dispatchEvent(new Event("loadend"));
    }
  }
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  return sent;
}

function attach(files: File[]) {
  let attachments: ChatAttachment[] = [];
  const reads = new ChatAttachmentReadLifecycle(() => {});
  const props = {
    attachmentLimits: limits,
    attachmentUpload: { authToken: "t", basePath: "" },
    attachmentReads: reads,
    getAttachments: () => attachments,
    onAttachmentsChange: (next: ChatAttachment[]) => {
      attachments = next;
    },
  };
  const admitted = appendChatAttachmentFiles(files, props);
  return { admitted, reads, current: () => attachments };
}

describe("chat attachment upload", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    sized("backup.zip", 500 * MB, "application/zip"),
    sized("film.mp4", 3000 * MB, "video/mp4"),
    sized("scan.gif", 15 * MB, "image/gif"),
  ])("sends $name to disk and only a reference in the message", async (file) => {
    const sent = stubUpload({ status: 200, response: { id: "file---id" } });
    const showToast = vi.spyOn(toast, "showToast");
    const h = attach([file]);
    expect(h.admitted).toBe(1);
    await vi.waitFor(() => expect(h.current()).toHaveLength(1));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toContain("upload=1");
    expect(sent[0]?.headers.Authorization).toBe("Bearer t");
    expect(sent[0]?.body).toBe(file);
    expect(h.current()[0]).toMatchObject({ fileName: file.name, sizeBytes: file.size });
    expect(buildChatApiAttachments(h.current())).toEqual([
      expect.objectContaining({
        mimeType: CHAT_UPLOAD_MIME,
        fileName: file.name,
        content: btoa("file---id"),
      }),
    ]);
    expect(chatAttachmentBatchBytes(h.current())).toBeLessThan(1024);
    expect(showToast).not.toHaveBeenCalled();
  });

  it("uploads what is past the message's own budget", async () => {
    const sent = stubUpload({ status: 200, response: { id: "file---id" } });
    const h = attach(
      Array.from({ length: 7 }, (_, i) => sized(`v${i}.bin`, 15 * MB, "application/octet-stream")),
    );
    expect(h.admitted).toBe(7);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
  });

  it("says what the Gateway said when it refuses", async () => {
    stubUpload({ status: 507, response: { error: "Not enough disk space" } });
    const showToast = vi.spyOn(toast, "showToast").mockImplementation(() => undefined as never);
    const h = attach([sized("backup.zip", 500 * MB, "application/zip")]);
    await vi.waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("Not enough disk space") }),
      ),
    );
    expect(h.current()).toEqual([]);
    expect(h.reads.pendingReads).toBe(0);
  });
});
