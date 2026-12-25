// Fork: buttons that switch who answers a chat — "Hand off to…" under a reply, Retry and
// "Choose another model" under a failed turn, and the "<new> is answering · Return to <previous>"
// chip by the composer. State and actions come from the chat's published handoff controller.
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import type { RefusalSignal } from "../../../../../src/shared/refusal-signal.js";
import { Icon } from "../../../components/solid/icon.tsx";
import { registerModelControlsEnglish } from "../../../i18n/locales/en-model-controls.ts";
import { registerEnglishCatalog, t } from "../../../lib/reactive/i18n.ts";
import { listen } from "../../../lib/reactive/listener.ts";
import { readChatGroupController } from "../chat-group-registry.ts";
import {
  isRefusalHandedOff,
  readChatHandoffController,
  sameChatAnswerer,
  type ChatHandoffController,
  type ChatHandoffTarget,
} from "../chat-handoff-registry.ts";
import { ChatGroupTargetLists } from "./chat-group-view.tsx";
import { followHandoffMenu } from "./chat-handoff-menu-placement.ts";

registerEnglishCatalog(registerModelControlsEnglish);

/** The chip's state: who answers now and who answered before, or undefined when not handed off. */
export function resolveChatHandoffChip(controller: ChatHandoffController | undefined) {
  if (!controller?.current || !controller.previous) {
    return undefined;
  }
  return {
    current: controller.labelOf(controller.current),
    previous: controller.labelOf(controller.previous),
    recorded: Boolean(controller.info?.handoff),
  };
}

export function ChatHandoffChip(props: { sessionKey?: string }) {
  const controller = createMemo(() => readChatHandoffController(props.sessionKey));
  const chip = createMemo(() => resolveChatHandoffChip(controller()));
  return (
    <Show when={chip()}>
      {(state) => (
        <div
          class="chat-composer-neighbor-card chat-composer-neighbor-card--info chat-handoff-chip"
          role="status"
          data-chat-handoff-chip
        >
          <span class="chat-composer-neighbor-card__icon" aria-hidden="true">
            <Icon name="arrowLeftRight" />
          </span>
          <div class="chat-composer-neighbor-card__copy">
            <strong>{t("chat.handoff.answering", { current: state().current })}</strong>
          </div>
          <button
            class="btn btn--sm"
            type="button"
            data-chat-handoff-return
            disabled={controller()?.busy}
            onClick={() => void controller()?.returnToPrevious()}
          >
            {t("chat.handoff.returnTo", { previous: state().previous })}
          </button>
          <Show when={state().recorded}>
            <button
              class="btn btn--sm btn--ghost"
              type="button"
              aria-label={t("chat.handoff.dismiss")}
              data-chat-handoff-dismiss
              onClick={() => controller()?.dismiss()}
            >
              <Icon name="x" />
            </button>
          </Show>
        </div>
      )}
    </Show>
  );
}

function HandoffTargetList(props: {
  label: string;
  targets: readonly ChatHandoffTarget[];
  controller: ChatHandoffController;
  onPick: (target: ChatHandoffTarget) => void;
}) {
  return (
    <Show when={props.targets.length > 0}>
      <div class="chat-handoff-menu__group" role="group" aria-label={props.label}>
        <div class="chat-handoff-menu__heading">{props.label}</div>
        <For each={props.targets} keyed={(target) => JSON.stringify(target.answerer)}>
          {(target) => (
            <button
              type="button"
              role="menuitem"
              class="chat-handoff-menu__item"
              data-chat-handoff-target={JSON.stringify(target().answerer)}
              disabled={sameChatAnswerer(target().answerer, props.controller.current)}
              onClick={() => props.onPick(target())}
            >
              {target().label}
            </button>
          )}
        </For>
      </div>
    </Show>
  );
}

/**
 * The hand-off menu (ACP agents and catalog models). Picking one hands the reply's question to
 * it; from the refusal hint (fork, I14) the refused turn is first left out of the model context.
 */
function HandoffMenu(props: {
  controller: ChatHandoffController;
  messageKey?: string;
  refusal?: RefusalSignal;
  class?: string;
  summaryClass: string;
  summaryLabel: string;
  summaryTitle: string;
  summary: JSX.Element;
}) {
  const [open, setOpen] = createSignal(false);
  // Fork: the same menu adds a participant to the chat instead ("Add to group chat").
  const [mode, setMode] = createSignal<"handoff" | "group">("handoff");
  const group = createMemo(() => {
    const controller = readChatGroupController(props.controller.sessionKey);
    const targets = controller?.targets;
    return targets && targets.agents.length + targets.acpAgents.length + targets.models.length
      ? controller
      : undefined;
  });
  let details: HTMLDetailsElement | undefined;
  let summary: HTMLElement | undefined;
  const close = () => {
    setOpen(false);
    setMode("handoff");
    if (details) {
      details.open = false;
    }
  };
  const pick = (target: ChatHandoffTarget) => {
    close();
    void props.controller.handOff(target.answerer, {
      resendBefore: props.messageKey,
      ...(props.refusal ? { refusal: props.refusal } : {}),
    });
  };
  return (
    <details
      ref={(element) => {
        details = element;
      }}
      class={["chat-handoff-menu", props.class]}
      data-chat-handoff-menu
      onToggle={(event: Event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}
    >
      <summary
        ref={(element) => {
          summary = element;
        }}
        class={props.summaryClass}
        aria-label={props.summaryLabel}
        title={props.summaryTitle}
        aria-disabled={props.controller.busy ? "true" : "false"}
        onClick={(event: MouseEvent) => {
          if (props.controller.busy) {
            event.preventDefault();
          }
        }}
      >
        {props.summary}
      </summary>
      <Show when={open()}>
        <HandoffPopover
          anchor={() => summary}
          root={() => details}
          onDismiss={(refocus) => {
            close();
            if (refocus) {
              summary?.focus();
            }
          }}
        >
          <Show when={group()}>
            <div class="chat-handoff-menu__modes" role="group">
              <button
                type="button"
                class={["btn btn--sm", { "btn--ghost": mode() !== "handoff" }]}
                aria-pressed={mode() === "handoff" ? "true" : "false"}
                data-chat-handoff-mode="handoff"
                onClick={() => setMode("handoff")}
              >
                {t("chat.group.handOffMode")}
              </button>
              <button
                type="button"
                class={["btn btn--sm", { "btn--ghost": mode() !== "group" }]}
                aria-pressed={mode() === "group" ? "true" : "false"}
                data-chat-handoff-mode="group"
                onClick={() => setMode("group")}
              >
                {t("chat.group.add")}
              </button>
            </div>
          </Show>
          <Show when={mode() === "group" && group()}>
            {(controller) => <ChatGroupTargetLists controller={controller()} onPicked={close} />}
          </Show>
          <Show when={mode() === "handoff" || !group()}>
            <Show when={props.controller.longContext}>
              <p class="chat-handoff-menu__warning" data-chat-handoff-long-context>
                {t("chat.handoff.longContext")}
              </p>
            </Show>
            <HandoffTargetList
              label={t("chat.handoff.agents")}
              targets={props.controller.agents}
              controller={props.controller}
              onPick={pick}
            />
            <HandoffTargetList
              label={t("chat.handoff.models")}
              targets={props.controller.models}
              controller={props.controller}
              onPick={pick}
            />
          </Show>
        </HandoffPopover>
      </Show>
    </details>
  );
}

/**
 * The open menu, placed in the top layer next to its button (F76). Like any menu button it closes
 * on a click outside it and on Escape (focus back on the button); a `<details>` alone does neither.
 */
function HandoffPopover(props: {
  anchor: () => HTMLElement | undefined;
  root: () => HTMLElement | undefined;
  onDismiss: (refocus: boolean) => void;
  children: JSX.Element;
}) {
  let menu: HTMLDivElement | undefined;
  onSettled(() => {
    const anchor = props.anchor();
    const stopFollowing = anchor && menu ? followHandoffMenu(anchor, menu) : undefined;
    const doc = (menu ?? anchor)?.ownerDocument ?? document;
    const stopOutside = listen(
      doc,
      "pointerdown",
      (event: Event) => {
        const target = event.target as Node | null;
        if (target && !props.root()?.contains(target)) {
          props.onDismiss(false);
        }
      },
      true,
    );
    const stopEscape = listen(doc, "keydown", (event: Event) => {
      if ((event as KeyboardEvent).key === "Escape") {
        event.preventDefault();
        props.onDismiss(true);
      }
    });
    return () => {
      stopFollowing?.();
      stopOutside();
      stopEscape();
    };
  });
  return (
    <div
      ref={(element) => {
        menu = element;
      }}
      class="chat-handoff-menu__popover"
      role="menu"
    >
      {props.children}
    </div>
  );
}

function hasHandoffTargets(controller: ChatHandoffController | undefined) {
  return Boolean(controller && controller.models.length + controller.agents.length > 0);
}

/** "Hand off to…" under an assistant reply: any model or ACP agent answers its question again. */
export function ChatHandoffMessageAction(props: { sessionKey?: string; messageKey?: string }) {
  const controller = createMemo(() => readChatHandoffController(props.sessionKey));
  return (
    <Show when={hasHandoffTargets(controller())}>
      <HandoffMenu
        controller={controller()!}
        messageKey={props.messageKey}
        summaryClass="chat-plugin-message-action chat-handoff-btn"
        summaryLabel={t("chat.handoff.handOffTitle")}
        summaryTitle={t("chat.handoff.handOff")}
        summary={<Icon name="arrowLeftRight" />}
      />
    </Show>
  );
}

/**
 * Fork (I14): under a reply that looks like a refusal, a hint with a **Hand off…** button that
 * opens the same menu. Nothing switches by itself: the user decides (Anthropic's usage policy
 * forbids intentionally bypassing safeguards). A phrase match is worded softer.
 */
export function ChatRefusalHint(props: {
  sessionKey?: string;
  messageKey?: string;
  refusal: RefusalSignal;
}) {
  const controller = createMemo(() => readChatHandoffController(props.sessionKey));
  return (
    <Show when={hasHandoffTargets(controller()) && !isRefusalHandedOff(props.messageKey)}>
      <div
        class={["chat-refusal-hint", { "chat-refusal-hint--weak": props.refusal === "phrase" }]}
        role="note"
        data-chat-refusal-hint={props.refusal}
      >
        <Icon name="arrowLeftRight" />
        <span class="chat-refusal-hint__text">
          {props.refusal === "phrase" ? t("chat.handoff.refusalMaybe") : t("chat.handoff.refusal")}
        </span>
        <HandoffMenu
          controller={controller()!}
          messageKey={props.messageKey}
          refusal={props.refusal}
          class="chat-refusal-hint__menu"
          summaryClass="btn btn--sm chat-refusal-hint__button"
          summaryLabel={t("chat.handoff.refusalButtonTitle")}
          summaryTitle={t("chat.handoff.refusalButtonTitle")}
          summary={t("chat.handoff.refusalButton")}
        />
      </div>
    </Show>
  );
}

/** Under a failed turn: Retry the same message with the same answerer, or pick another model. */
export function ChatTurnFailureActions(props: {
  sessionKey?: string;
  messageKey?: string;
  /** Fork (N64): upstream's Try again is shown, so hide the duplicate fork Retry. */
  nativeRetryShown?: boolean;
}) {
  const controller = createMemo(() => readChatHandoffController(props.sessionKey));
  return (
    <Show when={controller()}>
      <span class="chat-turn-failure-actions" data-chat-turn-failure-actions>
        <Show when={!props.nativeRetryShown}>
          <button
            class="btn btn--sm"
            type="button"
            title={t("chat.handoff.retryTitle")}
            disabled={controller()?.busy}
            data-chat-turn-retry
            onClick={() => controller()?.retry(props.messageKey)}
          >
            <Icon name="repeat" />
            {t("chat.handoff.retry")}
          </button>
        </Show>
        <button
          class="btn btn--sm btn--ghost"
          type="button"
          disabled={controller()?.busy}
          data-chat-turn-choose-model
          onClick={() => controller()?.chooseAnotherModel(props.messageKey)}
        >
          {t("chat.handoff.chooseAnotherModel")}
        </button>
      </span>
    </Show>
  );
}
