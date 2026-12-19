import { expect, it } from "vitest";
import { resolveSessionRenameValue } from "./session-rename.ts";

it("prefills the rename of an imported catalog chat with the title shown in the tree", () => {
  expect(
    resolveSessionRenameValue({
      key: "agent:main:catalog-import:abc123",
      displayName: "Report improvements",
    }),
  ).toBe("Report improvements");
  expect(
    resolveSessionRenameValue({
      key: "agent:main:catalog-import:abc123",
      label: "Own label",
      displayName: "Report improvements",
    }),
  ).toBe("Own label");
  expect(resolveSessionRenameValue({ key: "agent:main:telegram:direct:1", displayName: "x" })).toBe(
    "",
  );
});

it("prefills the rename of an automation chat with the job name shown in the tree", () => {
  expect(
    resolveSessionRenameValue({
      key: "agent:demo:cron:dfb86914-cf86-4e5e-a0a5-ebe7f89b50b9",
      displayName: "demo-daily-check",
    }),
  ).toBe("demo-daily-check");
  // Falls back to the derived title when no displayName is present.
  expect(
    resolveSessionRenameValue({
      key: "agent:demo:cron:13aa62a0-d5e2-476a-bbb6-fcd219060b10",
      derivedTitle: "demo-morning-check",
    }),
  ).toBe("demo-morning-check");
  // An explicit user label still wins over the generated job name.
  expect(
    resolveSessionRenameValue({
      key: "agent:demo:cron:ce18c1ed-0096-4297-b66c-9693cbc7925d",
      label: "Nightly report",
      displayName: "demo-morning",
    }),
  ).toBe("Nightly report");
});
