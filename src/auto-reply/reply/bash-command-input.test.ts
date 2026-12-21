import { expect, it } from "vitest";

import { isBangCommandInput } from "./bash-command-input.js";

it.each<[string | undefined, boolean]>([
  // Genuine bash shorthand — stays a command.
  ["!ls", true],
  ["! ls", true],
  ["!git status", true],
  ["  !pwd", true],
  ["!./run.sh", true],
  // Markdown image prefix — already excluded.
  ["![alt](http://example.com/x.png)", false],
  // GitLab merge-request references (`!<digits>`) are plain text, not commands.
  ["!9962: мой блокер автору не доставлен. Почему?", false],
  ["!123", false],
  ["!1", false],
  ["  !42 fix", false],
  // Non-leading bang / empty are not commands.
  ["hello !9962", false],
  ["", false],
  [undefined, false],
])("isBangCommandInput(%j) === %s", (text, expected) => {
  expect(isBangCommandInput(text)).toBe(expected);
});
