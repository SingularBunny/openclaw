/* @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "./chat-detail-panel.tsx";
import type { SidebarContent } from "./chat-sidebar-content-types.ts";
import { createChatSidebarContainer } from "./chat-sidebar.test-support.ts";

type DetailPanel = HTMLElement & {
  content: SidebarContent | null;
  updateComplete: Promise<unknown>;
  onRevealInFileManager: ((path: string) => void) | null;
};

let container: HTMLElement;

beforeEach(() => {
  container = createChatSidebarContainer();
  document.body.append(container);
});

afterEach(async () => {
  container.remove();
  await vi.dynamicImportSettled();
});

describe("Open folder in file manager on a file the reader cannot preview (F96)", () => {
  it("shows the button on the file card while a revealer is given", async () => {
    const panel = document.createElement("openclaw-chat-detail-panel") as DetailPanel;
    const reveal = vi.fn();
    panel.onRevealInFileManager = reveal;
    panel.content = {
      kind: "markdown",
      content: "This file is not previewable inline.",
      fileDownload: { path: "/home/u/run-cwd/b.bin", name: "b.bin", download: async () => null },
    };
    container.append(panel);
    try {
      await panel.updateComplete;
      const button = panel.querySelector<HTMLButtonElement>("[data-file-reveal-file-manager]");
      expect(button?.getAttribute("aria-label")).toBe("Open folder in file manager");
      button!.click();
      expect(reveal).toHaveBeenCalledWith("/home/u/run-cwd/b.bin");

      panel.onRevealInFileManager = null;
      await panel.updateComplete;
      expect(panel.querySelector("[data-file-reveal-file-manager]")).toBeNull();
    } finally {
      panel.remove();
    }
  });
});
