/* @vitest-environment jsdom */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installModelPickerLayout } from "../../../test-helpers/model-picker-layout.ts";
import { flush, waitForSolid } from "../../../test-helpers/solid-settle.ts";
import type { ChatModelPickerTargetGroup } from "./chat-model-picker-options.ts";
import { targetGroupCount } from "./chat-model-picker-target-fork.tsx";
import {
  modelControlSelector,
  modelOption,
  mountModelPicker,
  waitForModelMenu,
} from "./chat-model-picker.test-support.tsx";

beforeAll(async () => {
  await import("./chat-model-picker-panel.tsx");
});

beforeEach(installModelPickerLayout);
afterEach(() => vi.restoreAllMocks());

function targetGroup(
  id: string,
  label: string,
  options: ChatModelPickerTargetGroup["options"],
): ChatModelPickerTargetGroup {
  return {
    id,
    label,
    errorLabel: "Unavailable",
    options,
    completion: { promise: Promise.resolve(options) },
  };
}

describe("targetGroupCount", () => {
  it("counts a group's rows like a provider heading", () => {
    expect(
      targetGroupCount({
        options: [
          { label: "A", value: "a" },
          { label: "B", value: "b" },
        ],
      }),
    ).toBe(2);
  });

  it("shows no count while a group has no rows yet", () => {
    expect(targetGroupCount({ options: [] })).toBeUndefined();
  });
});

describe("target groups in the model picker", () => {
  it("count rows in the heading and name the group on each search result", async () => {
    const agentModels = targetGroup("agent-models", "Helper models", [
      { label: "Needle large", value: "large" },
      { label: "Needle small", value: "small" },
    ]);
    const { container } = mountModelPicker({
      open: true,
      modelOptions: [modelOption("fixture", "current", { label: "Needle current" })],
      targetGroups: [agentModels],
    });
    await waitForModelMenu(container);
    await waitForSolid(() =>
      expect(container.querySelector(modelControlSelector("target", "large"))).not.toBeNull(),
    );
    const heading = container.querySelector(
      '[data-chat-model-target-group="agent-models"] [data-chat-model-target-heading]',
    );
    expect(heading?.textContent).toBe("Helper models2");
    expect(heading?.querySelector("[data-chat-model-target-count]")?.textContent).toBe("2");

    const search = container.querySelector<HTMLInputElement>(modelControlSelector("search"))!;
    search.value = "needle";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    expect(container.querySelector("[data-chat-model-filtering]")).not.toBeNull();
    for (const value of ["large", "small"]) {
      const row = container.querySelector<HTMLElement>(modelControlSelector("target", value))!;
      expect(row.hidden).toBe(false);
      expect(row.querySelector(".chat-controls__target-group-caption")?.textContent).toBe(
        "Helper models",
      );
    }
    // Model rows keep their provider mark and get no group caption.
    expect(
      container
        .querySelector(modelControlSelector("option", "fixture/current"))
        ?.querySelector(".chat-controls__target-group-caption"),
    ).toBeNull();
  });
});
