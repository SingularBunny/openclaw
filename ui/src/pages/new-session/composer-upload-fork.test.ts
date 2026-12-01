/* @vitest-environment jsdom */

import { expectDefined } from "@openclaw/normalization-core";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { CHAT_UPLOAD_MIME } from "../../../../src/shared/chat-upload.js";
import { waitForFast } from "../../test-helpers/wait-for.ts";
import { NewSessionAttachmentDraft } from "./attachment-draft.ts";
import { createNewSessionComposerTextarea } from "./composer-textarea.ts";
import { composerContext, mountNewSessionComposer } from "./composer.test-support.ts";
import type { NewSessionComposerOptions } from "./composer.tsx";
import { NewSessionModelControl } from "./model-control.ts";
import { PaletteSessionDraft } from "./palette-session-draft.ts";

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const MB = 1024 * 1024;

function largeFile() {
  const file = new File(["x"], "dump.zip", { type: "application/zip" });
  Object.defineProperty(file, "size", { value: 500 * MB });
  return file;
}

function dropEvent(file: File): Event {
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { files: [file], types: ["Files"] } });
  return event;
}

function stubUpload() {
  const sent: { url: string; token?: string }[] = [];
  class FakeXhr extends EventTarget {
    upload = new EventTarget();
    url = "";
    token?: string;
    status = 0;
    response: unknown = null;
    responseType = "";
    open(_method: string, url: string) {
      this.url = url;
    }
    setRequestHeader(name: string, value: string) {
      if (name === "Authorization") {
        this.token = value;
      }
    }
    abort() {}
    send() {
      sent.push({ url: this.url, token: this.token });
      this.status = 200;
      this.response = { id: "dump---1.zip" };
      this.dispatchEvent(new Event("load"));
      this.dispatchEvent(new Event("loadend"));
    }
  }
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  return sent;
}

function gatewayContext() {
  const context = composerContext({
    client: null,
    hello: {
      auth: { deviceToken: "device" },
      policy: { attachments: { maxBytes: 20 * MB, maxImageBytes: 6 * MB }, maxPayload: 160 * MB },
    } as never,
  });
  return Object.assign(context, { basePath: "/ui" });
}

it("a large file dropped on the new chat page goes to the Gateway's disk", async () => {
  const sent = stubUpload();
  const context = gatewayContext();
  const container = document.createElement("div");
  const attachmentDraft = new NewSessionAttachmentDraft(
    () => mounted.rerender(),
    () => {},
  );
  const composerTextarea = createNewSessionComposerTextarea();
  const modelControl = new NewSessionModelControl(() => {});
  const options = (): NewSessionComposerOptions => ({
    agentId: "main",
    attachmentDraft,
    canSubmit: true,
    context,
    draftOwnerKey: "upload",
    isCatalogTarget: true,
    message: "",
    modelControl,
    requiresModifier: false,
    onChange: () => mounted.rerender(),
    submitting: false,
    onInput: () => {},
    onSubmit: () => {},
  });
  const mounted = mountNewSessionComposer(options, composerTextarea, container);
  onTestFinished(() => {
    attachmentDraft.reset();
    composerTextarea.disconnect();
    mounted.unmount();
  });
  expectDefined(
    container.querySelector(".new-session-page__composer"),
    "new-session composer",
  ).dispatchEvent(dropEvent(largeFile()));
  await waitForFast(() => expect(attachmentDraft.attachments).toHaveLength(1));
  expect(attachmentDraft.attachments[0]).toMatchObject({
    fileName: "dump.zip",
    mimeType: CHAT_UPLOAD_MIME,
  });
  expect(sent).toEqual([
    {
      url: "/ui/__openclaw__/assistant-media?upload=1&filename=dump.zip",
      token: "Bearer device",
    },
  ]);
});

it("the command palette's new chat has the same upload target, also when a file is dropped", async () => {
  const sent = stubUpload();
  const context = gatewayContext();
  const attachmentDraft = new NewSessionAttachmentDraft(
    () => {},
    () => {},
  );
  onTestFinished(() => attachmentDraft.reset());
  const owner = {
    read: () => ({ open: true, context }),
    synchronizePresentationScope: () => {},
    messageLocked: false,
    submitting: false,
    draft: {
      submission: { attachmentDraft, clearError: () => {}, pendingPlacement: {} },
    },
    attachmentProps: PaletteSessionDraft.prototype.attachmentProps,
  };
  const handlers = PaletteSessionDraft.createDropHandlers(() => owner as never);
  handlers.onDrop(dropEvent(largeFile()) as DragEvent);
  await waitForFast(() => expect(attachmentDraft.attachments).toHaveLength(1));
  expect(attachmentDraft.attachments[0]?.mimeType).toBe(CHAT_UPLOAD_MIME);
  expect(sent[0]?.token).toBe("Bearer device");
});
