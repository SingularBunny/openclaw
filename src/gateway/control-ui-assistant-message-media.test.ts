import { describe, expect, it } from "vitest";
import { messageMediaSources } from "./control-ui-assistant-message-media.js";

describe("messageMediaSources (N57: file:// refs become serveable sources)", () => {
  it("surfaces a file:// path from an assistant reply as a media source", () => {
    const sources = messageMediaSources({
      role: "assistant",
      content: "Готово. Вставь `file:///home/user/Downloads/chrome_delete_console.js` в адрес.",
    });
    expect(sources).toContain("file:///home/user/Downloads/chrome_delete_console.js");
  });

  it("surfaces file:// refs from assistant content blocks", () => {
    const sources = messageMediaSources({
      role: "assistant",
      content: [{ type: "text", text: "see file:///a/b/report.html for details" }],
    });
    expect(sources).toContain("file:///a/b/report.html");
  });

  it("does not surface file:// refs from a user message", () => {
    const sources = messageMediaSources({
      role: "user",
      content: "file:///home/user/Downloads/x.js",
    });
    expect(sources).not.toContain("file:///home/user/Downloads/x.js");
  });

  it("returns no file sources when the assistant reply has none", () => {
    const sources = messageMediaSources({ role: "assistant", content: "plain text, no files" });
    expect(sources.some((source) => source.startsWith("file://"))).toBe(false);
  });
});
