// Fork: "Allow all in this chat" for exec approvals of a chat that a model inside OpenClaw answers
// (OpenRouter, DeepSeek, Groq, a local model, Claude CLI under OpenClaw's prompts). While it is on,
// the Gateway approves each command that would ask in this chat once, without a card
// (exec.approval.chat.get/set). It reuses the ACP agents' composer toggle; a chat bound to an ACP
// agent keeps that agent's own switch.
import { t } from "../../i18n/index.ts";
import { registerModelControlsEnglish } from "../../i18n/locales/en-model-controls.ts";
import { canCallGatewayMethod } from "../../lib/gateway-methods.ts";
import { registerEnglishCatalog } from "../../lib/reactive/i18n.ts";
import type { ChatAcpPermissionToggleProps } from "./chat-acp-permissions.ts";
import { setChatError } from "./chat-history-state.ts";
import type { ChatPageHost } from "./chat-state-host.ts";

registerEnglishCatalog(registerModelControlsEnglish);

export const CHAT_EXEC_ALLOW_ALL_GET_METHOD = "exec.approval.chat.get";
export const CHAT_EXEC_ALLOW_ALL_SET_METHOD = "exec.approval.chat.set";

type ChatExecAllowAllState = { allowAll: boolean; pending?: boolean };

const statesByHost = new WeakMap<object, Map<string, ChatExecAllowAllState>>();
const loading = new WeakMap<object, Set<string>>();

function gatewaySnapshot(state: ChatPageHost) {
  return {
    client: state.client,
    hello: state.hello,
    phase: state.connected ? ("connected" as const) : ("offline" as const),
  };
}

export function readChatExecAllowAll(state: ChatPageHost, sessionKey: string) {
  return statesByHost.get(state)?.get(sessionKey);
}

function storeState(state: ChatPageHost, sessionKey: string, next: ChatExecAllowAllState) {
  const map = statesByHost.get(state) ?? new Map<string, ChatExecAllowAllState>();
  statesByHost.set(state, map);
  map.set(sessionKey, next);
  state.requestUpdate?.();
}

/** The Gateway has the switch and this connection may turn it on (admin, like Full mode). */
export function canSetChatExecAllowAll(state: ChatPageHost): boolean {
  return canCallGatewayMethod(
    gatewaySnapshot(state),
    CHAT_EXEC_ALLOW_ALL_SET_METHOD,
    "operator.admin",
  );
}

export async function refreshChatExecAllowAll(
  state: ChatPageHost,
  sessionKey = state.sessionKey,
): Promise<void> {
  if (
    !state.client ||
    !canCallGatewayMethod(gatewaySnapshot(state), CHAT_EXEC_ALLOW_ALL_GET_METHOD, "operator.read")
  ) {
    return;
  }
  try {
    const result = await state.client.request<{ allowAll?: unknown }>(
      CHAT_EXEC_ALLOW_ALL_GET_METHOD,
      { sessionKey },
    );
    storeState(state, sessionKey, { allowAll: result?.allowAll === true });
  } catch {
    // An older Gateway without the method shows no toggle.
  }
}

/** Reads the switch once per chat; later reads follow the switches made here. */
export function ensureChatExecAllowAll(state: ChatPageHost, sessionKey = state.sessionKey) {
  const pending = loading.get(state) ?? new Set<string>();
  loading.set(state, pending);
  if (readChatExecAllowAll(state, sessionKey) || pending.has(sessionKey)) {
    return;
  }
  pending.add(sessionKey);
  void refreshChatExecAllowAll(state, sessionKey).finally(() => pending.delete(sessionKey));
}

export async function setChatExecAllowAll(
  state: ChatPageHost,
  allowAll: boolean,
  sessionKey = state.sessionKey,
): Promise<boolean> {
  const current = readChatExecAllowAll(state, sessionKey) ?? { allowAll: false };
  if (current.pending) {
    return false;
  }
  if (!state.client || !canSetChatExecAllowAll(state)) {
    setChatError(state, t("chat.execAllowAll.failed", { reason: t("chat.execAllowAll.noAccess") }));
    return false;
  }
  storeState(state, sessionKey, { ...current, pending: true });
  try {
    await state.client.request(CHAT_EXEC_ALLOW_ALL_SET_METHOD, { sessionKey, allowAll });
    storeState(state, sessionKey, { allowAll });
    return true;
  } catch (error) {
    storeState(state, sessionKey, { allowAll: current.allowAll });
    setChatError(state, t("chat.execAllowAll.failed", { reason: String(error) }));
    return false;
  }
}

/** The composer toggle of a chat no ACP agent is bound to; undefined until the switch is read. */
export function buildChatExecAllowAllToggle(params: {
  state: ChatPageHost;
  sessionKey: string;
}): ChatAcpPermissionToggleProps | undefined {
  const { state, sessionKey } = params;
  ensureChatExecAllowAll(state, sessionKey);
  const current = readChatExecAllowAll(state, sessionKey);
  if (!current) {
    return undefined;
  }
  return {
    kind: "exec",
    agent: "",
    mode: current.allowAll ? "allow-all" : "ask",
    pending: current.pending === true,
    disabled: !canSetChatExecAllowAll(state),
    onSelect: (mode) => setChatExecAllowAll(state, mode === "allow-all", sessionKey),
  };
}
