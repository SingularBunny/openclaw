import { describe, expect, it } from "vitest";
import { extractAssistantFileReferences } from "./assistant-file-references.ts";

describe("extractAssistantFileReferences (N57: surface agent-saved files)", () => {
  it("finds a backticked file:// reference and names it by its basename", () => {
    const refs = extractAssistantFileReferences(
      "Готово. Вставь `file:///home/user/Downloads/chrome_delete_console.js` в адресную строку.",
    );
    expect(refs).toEqual([
      {
        uri: "file:///home/user/Downloads/chrome_delete_console.js",
        path: "/home/user/Downloads/chrome_delete_console.js",
        fileName: "chrome_delete_console.js",
      },
    ]);
  });

  it("returns nothing when there is no file:// reference", () => {
    expect(extractAssistantFileReferences("No files here, just text and https://example.com.")).toEqual(
      [],
    );
  });

  it("dedupes repeated references and keeps first-seen order", () => {
    const refs = extractAssistantFileReferences(
      "See file:///a/b/report.html and again file:///a/b/report.html, plus file:///a/c/data.csv.",
    );
    expect(refs.map((r) => r.path)).toEqual(["/a/b/report.html", "/a/c/data.csv"]);
  });

  it("drops trailing sentence punctuation from the matched path", () => {
    const refs = extractAssistantFileReferences("Saved to file:///home/user/x/out.json.");
    expect(refs[0]?.path).toBe("/home/user/x/out.json");
    expect(refs[0]?.fileName).toBe("out.json");
  });

  it("decodes percent-encoded path segments for display", () => {
    const refs = extractAssistantFileReferences("file:///home/user/My%20Notes/plan%20v2.md");
    expect(refs[0]?.path).toBe("/home/user/My Notes/plan v2.md");
    expect(refs[0]?.fileName).toBe("plan v2.md");
  });

  it("ignores a bare file:// with no absolute path", () => {
    expect(extractAssistantFileReferences("file://relative or file:// alone")).toEqual([]);
  });
});
