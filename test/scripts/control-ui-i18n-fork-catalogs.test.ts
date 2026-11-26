import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { CONTROL_UI_FORK_ENGLISH_ONLY_CATALOGS } from "../../scripts/lib/control-ui-i18n-fork-catalogs.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Fork: a fork's English-only catalog missing from the list made `ui:i18n:verify` report its keys
// (chat.composerStatus.*) as missing although the Control UI registers them on first use.
it("lists every English catalog the source composition does not read", () => {
  const loader = readFileSync(path.join(ROOT, "scripts/lib/control-ui-i18n-catalog.ts"), "utf8");
  const unread = readdirSync(path.join(ROOT, "ui/src/i18n/locales"))
    .filter((file) => /^en-.+\.ts$/u.test(file) && !file.includes(".test."))
    .filter((file) => !loader.includes(`"${file}"`));
  expect(unread.toSorted()).toEqual(
    [...CONTROL_UI_FORK_ENGLISH_ONLY_CATALOGS.keys()]
      .filter((file) => !loader.includes(`"${file}"`))
      .toSorted(),
  );
});
