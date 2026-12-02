// @vitest-environment jsdom
import { fireEvent } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import * as toast from "../../../lib/toast.ts";
import { mountSolid } from "../../../test-helpers/mount-solid.ts";
import { flush, waitForSolid } from "../../../test-helpers/solid-settle.ts";
import { CompactAttachmentCard } from "./chat-attachment-card-solid.tsx";
import { AttachmentLocationButton, attachmentLocation } from "./chat-attachment-location-fork.tsx";

// Fork (F111): every attachment that is a file on the Gateway host opens its folder.
const context = { sessionKey: "agent:main:main", agentId: "main", authToken: "t" };
afterEach(() => vi.unstubAllGlobals());

it.each(["/home/me/a.pdf", "media://inbound/b.docx", "~/c.mp3", "docs/d.bin"])(
  "asks the Gateway for the folder of %s",
  async (source) => {
    const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const view = mountSolid(() => (
      <AttachmentLocationButton location={attachmentLocation(source, context)} class="btn" />
    ));
    flush();
    fireEvent.click(view.getByRole("button", { name: "Open file location" }));
    await waitForSolid(() => expect(fetchMock).toHaveBeenCalledOnce());
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toContain("meta=1&reveal=1");
    expect(new URL(String(url), "http://gateway").searchParams.get("source")).toBe(source);
    expect(init.method).toBe("POST");
  },
);

it("asks the Gateway for the folder of a file the agent sent", async () => {
  const source =
    "/api/chat/media/outgoing/agent%3Amain%3Amain/712d5ff1-6511-425c-a881-8822076235b7/full";
  const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  const view = mountSolid(() => (
    <AttachmentLocationButton location={attachmentLocation(source, context)} class="btn" />
  ));
  flush();
  fireEvent.click(view.getByRole("button", { name: "Open file location" }));
  await waitForSolid(() => expect(fetchMock).toHaveBeenCalledOnce());
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(String(url)).toBe(`${source}?reveal=1`);
  expect(init.method).toBe("POST");
});

it("has no button for a web link or a file that lives elsewhere", () => {
  for (const source of ["https://example.com/a.pdf", "data:text/plain,x"]) {
    expect(attachmentLocation(source, context)).toBeUndefined();
  }
});

it("says why the folder did not open", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response('{"error":"needs operator.admin"}', { status: 403 })),
  );
  const showToast = vi.spyOn(toast, "showToast").mockImplementation(() => undefined as never);
  const view = mountSolid(() => (
    <AttachmentLocationButton location={attachmentLocation("/a.pdf", context)} class="btn" />
  ));
  flush();
  fireEvent.click(view.getByRole("button", { name: "Open file location" }));
  await waitForSolid(() =>
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining("needs operator.admin") }),
    ),
  );
});

it("is on the card and does not open the preview", () => {
  const open = vi.fn();
  const reveal = vi.fn(async () => {});
  const view = mountSolid(() => (
    <CompactAttachmentCard kind="document" label="a.pdf" onExpand={open} location={reveal} />
  ));
  flush();
  fireEvent.click(view.getByRole("button", { name: "Open file location" }));
  expect(reveal).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
});
