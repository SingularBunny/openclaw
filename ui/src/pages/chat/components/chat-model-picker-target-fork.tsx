// Fork (F104, F108): target groups of the composer's model picker (another model, an ACP agent, the
// bound agent's own models) read like provider groups: the heading carries the row count, a search
// result names its group, and while an agent answers the chat its current row carries the check
// instead of the chat's own model. Kept out of the upstream picker files so a port touches only the
// call sites.
import { Icon } from "../../../components/solid/icon.tsx";
import type { ChatModelPickerTargetGroup } from "./chat-model-picker-options.ts";

/** No catalog model has this value, so no chat model row (Default included) matches it. */
const NO_CHAT_MODEL_SELECTED = "\u0000target-answers";

/** Fork (F108): a target group answering the chat holds the picker's selection. */
export function targetGroupsHoldSelection(
  groups: readonly Pick<ChatModelPickerTargetGroup, "selectedValue">[] | undefined,
): boolean {
  return Boolean(groups?.some((group) => group.selectedValue !== undefined));
}

/**
 * Fork (F108): the value the chat's own model rows compare against. While an agent answers, none of
 * them is selected; the chat's model comes back with the check once the chat returns to it.
 */
export function chatModelRowSelectionValue(
  selectedModelValue: string,
  groups: readonly Pick<ChatModelPickerTargetGroup, "selectedValue">[] | undefined,
): string {
  return targetGroupsHoldSelection(groups) ? NO_CHAT_MODEL_SELECTED : selectedModelValue;
}

/** Fork (F108): the target row answering the chat (the bound agent, its current model). */
export function isTargetOptionSelected(
  group: Pick<ChatModelPickerTargetGroup, "selectedValue">,
  value: string,
): boolean {
  return (
    group.selectedValue !== undefined && group.selectedValue !== "" && group.selectedValue === value
  );
}

/** Provider headings show "Groq 5"; a target group with rows shows its count the same way. */
export function targetGroupCount(
  group: Pick<ChatModelPickerTargetGroup, "options">,
): number | undefined {
  return group.options.length > 0 ? group.options.length : undefined;
}

export function ChatModelPickerTargetHeading(props: {
  group: Pick<ChatModelPickerTargetGroup, "label" | "options">;
}) {
  const count = () => targetGroupCount(props.group);
  return (
    <div class="chat-controls__provider-heading" data-chat-model-target-heading>
      <span class="chat-controls__provider-icon chat-controls__target-icon" aria-hidden="true">
        <Icon name="terminal" />
      </span>
      <span>{props.group.label}</span>
      {count() === undefined ? undefined : <span data-chat-model-target-count>{count()}</span>}
    </div>
  );
}

/**
 * Search hides group headings; a provider row still shows its brand mark, but every target row has
 * the same terminal mark, so a result names its group ("Junie models") instead (CSS shows it only
 * while filtering).
 */
export function ChatModelPickerTargetGroupCaption(props: { label: string }) {
  return (
    <span class="chat-controls__model-option-meta chat-controls__target-group-caption">
      {props.label}
    </span>
  );
}
