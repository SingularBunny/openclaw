/* @vitest-environment jsdom */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installModelPickerLayout } from "../../../test-helpers/model-picker-layout.ts";
import { flush, waitForSolid } from "../../../test-helpers/solid-settle.ts";
import {
  isModelPickerOptionSelected,
  type ChatModelPickerTargetGroup,
} from "./chat-model-picker-options.ts";
import {
  chatModelRowSelectionValue,
  isTargetOptionSelected,
  targetGroupCount,
} from "./chat-model-picker-target-fork.tsx";
import {
  modelControlSelector,
  modelOption,
  modelPickerProps,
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
  selectedValue?: string,
): ChatModelPickerTargetGroup {
  return {
    id,
    label,
    errorLabel: "Unavailable",
    options,
    completion: { promise: Promise.resolve(options) },
    ...(selectedValue === undefined ? {} : { selectedValue }),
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

describe("selection while an agent answers the chat", () => {
  const chatModel = modelOption("fixture", "current");
  const defaultRow = modelOption("fixture", "default", { isDefault: true });

  it("keeps the chat's model selected when no target group answers", () => {
    const value = chatModelRowSelectionValue("fixture/current", [
      targetGroup("agents", "Agents", []),
    ]);
    expect(value).toBe("fixture/current");
    expect(isModelPickerOptionSelected(chatModel, value)).toBe(true);
  });

  it("selects no chat model row, Default included, while a target group answers", () => {
    for (const current of ["fixture/current", ""]) {
      const value = chatModelRowSelectionValue(current, [
        targetGroup("agent-models", "Helper models", [], ""),
      ]);
      expect(isModelPickerOptionSelected(chatModel, value)).toBe(false);
      expect(isModelPickerOptionSelected(defaultRow, value)).toBe(false);
    }
  });

  it("selects the answering target's current row only", () => {
    const group = targetGroup("agent-models", "Helper models", [], "large");
    expect(isTargetOptionSelected(group, "large")).toBe(true);
    expect(isTargetOptionSelected(group, "small")).toBe(false);
    // The current model is not known yet: nothing in the group is checked.
    expect(isTargetOptionSelected(targetGroup("agent-models", "Helper models", [], ""), "")).toBe(
      false,
    );
    expect(isTargetOptionSelected(targetGroup("agents", "Agents", []), "helper")).toBe(false);
  });

  it("moves the check from the chat's model to the agent's model and back", async () => {
    const options = [
      { label: "Large", value: "large" },
      { label: "Small", value: "small" },
    ];
    const { container, update } = mountModelPicker({
      open: true,
      modelOptions: [chatModel],
      selectedModelValue: "fixture/current",
      targetGroups: [targetGroup("agent-models", "Helper models", options, "large")],
    });
    await waitForModelMenu(container);
    await waitForSolid(() =>
      expect(container.querySelector(modelControlSelector("target", "large"))).not.toBeNull(),
    );
    const own = () =>
      container.querySelector<HTMLElement>(modelControlSelector("option", "fixture/current"))!;
    const target = (value: string) =>
      container.querySelector<HTMLElement>(modelControlSelector("target", value))!;
    const checked = (row: HTMLElement) =>
      row.querySelector(".chat-controls__inline-select-check") !== null;
    expect(own().getAttribute("aria-selected")).toBe("false");
    expect(checked(own())).toBe(false);
    expect(target("large").getAttribute("aria-selected")).toBe("true");
    expect(checked(target("large"))).toBe(true);
    expect(target("small").getAttribute("aria-selected")).toBe("false");
    expect(checked(target("small"))).toBe(false);

    // Returned to the chat's model: the group no longer answers.
    update(
      modelPickerProps({
        open: true,
        modelOptions: [chatModel],
        selectedModelValue: "fixture/current",
        targetGroups: [targetGroup("agent-models", "Helper models", options)],
      }),
    );
    await waitForSolid(() => expect(own().getAttribute("aria-selected")).toBe("true"));
    expect(checked(own())).toBe(true);
    expect(target("large").getAttribute("aria-selected")).toBe("false");
    expect(checked(target("large"))).toBe(false);
  });
});
