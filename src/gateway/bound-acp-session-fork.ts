// Fork (F109): an ACP session a Control UI chat is handed to in place (`/acp spawn <agent> --bind here`, any ACP
// agent) answers inside that chat; it is not a chat of its own. Its rows carry `boundToSessionKey` (the chat it is
// bound to) so the sidebar leaves them out. Unbound/standalone ACP sessions carry nothing and keep their rows.
//
// Row presentation is synchronous, so the binding is read from a small cache: committed binding changes update it
// directly, and an ACP key not seen yet (or a stale entry) is looked up in the background for the next presentation.
//
// `/acp close` ("Return to <model>") deletes the binding but keeps the session's row, so the close stores the chat in
// the session entry (`closedAcpChatKey`); presentation passes it here and session events read it back.
import { currentConversationBindingPublication } from "../infra/outbound/current-conversation-bindings.publication.js";
import { listSessionBindingsBySessionsAsync } from "../infra/outbound/session-binding-service.js";
import type { SessionBindingRecord } from "../infra/outbound/session-binding.types.js";
import { isAcpSessionKey } from "../sessions/session-key-utils.js";

/** The chat surface whose conversation id is the bound chat's session key. */
const CHAT_BINDING_CHANNEL = "webchat";
/** Bindings changed outside the committed-fact stream are picked up after this long. */
const BOUND_ACP_SESSION_TTL_MS = 30_000;

type Lookup = (
  targetSessionKeys: readonly string[],
) => Promise<Map<string, SessionBindingRecord[]>>;
type CacheEntry = { chatKey: string | null; checkedAt: number };

const cache = new Map<string, CacheEntry>();
const pending = new Set<string>();
/** Generation of the latest committed binding change that touched each target. */
const touched = new Map<string, number>();
/** Chats of closed ACP sessions, from their entries. */
const closed = new Map<string, string>();
let generation = 0;
let lookup: Lookup = listSessionBindingsBySessionsAsync;
let now: () => number = Date.now;
let unsubscribe: (() => void) | undefined;

function normalizeKey(sessionKey: string): string {
  return sessionKey.trim().toLowerCase();
}

/** The chat a binding record ties an ACP session to, when it is a live chat binding. */
export function boundAcpChatKeyFromRecord(
  record: SessionBindingRecord | null | undefined,
): string | undefined {
  if (
    !record ||
    record.status !== "active" ||
    record.conversation?.channel !== CHAT_BINDING_CHANNEL ||
    !isAcpSessionKey(record.targetSessionKey)
  ) {
    return undefined;
  }
  return record.conversation.conversationId?.trim() || undefined;
}

function chatKeyFromRecords(records: readonly SessionBindingRecord[] | undefined): string | null {
  for (const record of records ?? []) {
    const chatKey = boundAcpChatKeyFromRecord(record);
    if (chatKey) {
      return chatKey;
    }
  }
  return null;
}

type BindingFactChange = Parameters<
  Parameters<typeof currentConversationBindingPublication.subscribeFacts>[0]
>[0];

function applyBindingFactChange(change: BindingFactChange): void {
  generation += 1;
  if (!("receipt" in change)) {
    if (change.kind === "unknown" || (change.kind === "settled" && change.outcome === "unknown")) {
      cache.clear();
      touched.clear();
      // Reads that started before this point may predate the unknown change.
      for (const key of pending) {
        touched.set(key, generation);
      }
    }
    return;
  }
  // A binding moved away from (or to) these targets: forget them, then install the postimages.
  for (const key of change.sessionKeys) {
    cache.delete(normalizeKey(key));
    touched.set(normalizeKey(key), generation);
  }
  for (const fact of change.receipt.facts.values()) {
    if (fact.kind !== "postimage") {
      continue;
    }
    const chatKey = boundAcpChatKeyFromRecord(fact.value);
    if (chatKey) {
      const key = normalizeKey(fact.value.targetSessionKey);
      cache.set(key, { chatKey, checkedAt: now() });
      touched.set(key, generation);
    }
  }
}

function ensureSubscribed(): void {
  unsubscribe ??= currentConversationBindingPublication.subscribeFacts(applyBindingFactChange);
}

function refresh(sessionKey: string, key: string): void {
  if (pending.has(key)) {
    return;
  }
  const started = generation;
  pending.add(key);
  void lookup([sessionKey])
    .then((bindings) => {
      // A committed binding change since the read started owns the entry instead.
      if ((touched.get(key) ?? 0) <= started) {
        cache.set(key, {
          chatKey: chatKeyFromRecords(bindings.get(sessionKey.trim())),
          checkedAt: now(),
        });
      }
    })
    .catch(() => {
      // Keep the previous answer; the next presentation after the TTL asks again.
      const previous = cache.get(key);
      cache.set(key, { chatKey: previous?.chatKey ?? null, checkedAt: now() });
    })
    .finally(() => {
      pending.delete(key);
    });
}

/**
 * The chat session an ACP session is bound to (`--bind here`), or undefined for any other session, for an
 * unbound ACP session, and while the first lookup of an ACP session is still running.
 */
export function readBoundAcpSessionChatKey(
  sessionKey: string | undefined | null,
  entry?: { closedAcpChatKey?: string },
): string | undefined {
  if (!sessionKey || !isAcpSessionKey(sessionKey)) {
    return undefined;
  }
  ensureSubscribed();
  const key = normalizeKey(sessionKey);
  if (entry) {
    const closedChatKey = entry.closedAcpChatKey?.trim();
    if (closedChatKey) {
      closed.set(key, closedChatKey);
    } else {
      closed.delete(key);
    }
  }
  const cached = cache.get(key);
  if (!cached || now() - cached.checkedAt > BOUND_ACP_SESSION_TTL_MS) {
    refresh(sessionKey, key);
  }
  return cached?.chatKey ?? closed.get(key);
}

export const boundAcpSessionTesting = {
  applyBindingFactChange,
  reset(options: { lookup?: Lookup; now?: () => number } = {}) {
    unsubscribe?.();
    unsubscribe = undefined;
    cache.clear();
    pending.clear();
    touched.clear();
    closed.clear();
    generation = 0;
    lookup = options.lookup ?? listSessionBindingsBySessionsAsync;
    now = options.now ?? Date.now;
  },
  async settle() {
    while (pending.size > 0) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    }
  },
};
