// Fork (F104): target groups of the composer's model picker (another model, an ACP agent, the bound
// agent's own models) read like provider groups: the heading carries the row count, and a search
// result names its group. Kept out of the upstream picker files so a port touches only the call sites.
import { Icon } from "../../../components/solid/icon.tsx";
import type { ChatModelPickerTargetGroup } from "./chat-model-picker-options.ts";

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
