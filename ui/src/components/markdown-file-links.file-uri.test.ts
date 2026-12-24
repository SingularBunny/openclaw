// Fork (N57): a claude-cli agent "sends" a saved file by writing its file:// URI in a reply. These
// must render as clickable file links so the host-open routing can serve them under the media roots.
import { expect, it } from "vitest";
import { htmlFragment } from "./markdown.test-support.ts";
import { toSanitizedMarkdownHtml } from "./markdown.ts";

const filePaths = (source: string) =>
  [...htmlFragment(toSanitizedMarkdownHtml(source, { fileLinks: true })).querySelectorAll<HTMLAnchorElement>(
    "a[data-file-path]",
  )].map((anchor) => anchor.dataset.filePath);

it("links a file:// URI to its absolute path, in a code span or prose", () => {
  expect(
    filePaths("Вставь `file:///home/user/Downloads/chrome_delete_console.js` в адресную строку."),
  ).toEqual(["/home/user/Downloads/chrome_delete_console.js"]);
  expect(filePaths("`file:///a/b/report.html`")).toEqual(["/a/b/report.html"]);
});

it("leaves bare absolute paths and non-file schemes unchanged", () => {
  expect(filePaths("`/home/user/x.js`")).toEqual(["/home/user/x.js"]);
  expect(filePaths("`https://example.com/x.js`")).toEqual([]);
  expect(filePaths("`file://relative/x.js`")).toEqual([]);
});
