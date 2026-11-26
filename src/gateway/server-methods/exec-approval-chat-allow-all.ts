// Fork: "Allow all in this chat" for exec approvals (models that run inside OpenClaw, Claude CLI
// under OpenClaw's prompts; ACP agents have their own switch in acpx). While it is on for a chat,
// a command that would ask there is approved once without a card, as if the user pressed
// Allow once: exec policy, deny rules, sandbox and the session's filesystem boundary stay as they
// are, automation (cron) cards still ask, and nothing is added to the allowlist. Stored per chat in
// the core state store, so it survives a Gateway restart; switching it on takes operator.admin
// (the bar of the Full permission mode), reading it operator.read. Switching it on also approves
// once each card of that chat still waiting (not automation), the same as a new command.
// The switch belongs to one conversation: a reset (/new, sessions.reset) that gives the chat a
// new session id, or deleting the chat, switches it off. Every lookup uses the canonical
// session-store key (chatAllowAllKey), the one the set/get methods store.
import { Type } from "typebox";
import { Value } from "typebox/value";
import { ErrorCodes, errorShape } from "../../../packages/gateway-protocol/src/index.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { resolveExecApprovalRequestAllowedDecisions } from "../../infra/exec-approvals.js";
import { createCorePluginStateKeyedStore } from "../../plugin-state/plugin-state-store.js";
import {
  onSessionIdentityMutation,
  type SessionIdentityMutation,
} from "../../sessions/session-lifecycle-events.js";
import type { ExecApprovalManager, ExecApprovalRecord } from "../exec-approval-manager.js";
import {
  resolveRequestedSessionStoreTarget,
  resolveSessionStoreKey,
} from "../session-store-key.js";
import { broadcastApprovalResolvedEvent } from "./approval-shared.js";
import type { GatewayRequestContext, GatewayRequestHandlers } from "./types.js";

export const EXEC_CHAT_ALLOW_ALL_RESOLVER = "allow-all-in-chat";

type ChatAllowAllRecord = { at: number };

export type ExecChatAllowAllStore = {
  get(sessionKey: string): Promise<boolean>;
  set(sessionKey: string, allowAll: boolean): Promise<void>;
};

function openStore() {
  return createCorePluginStateKeyedStore<ChatAllowAllRecord>({
    ownerId: "core:exec-approvals",
    namespace: "chat-allow-all",
    maxEntries: 10_000,
    overflowPolicy: "evict-oldest",
  });
}

/** Per-chat switch, cached in memory; the store is the source after a restart. */
export function createExecChatAllowAllStore(
  open: () => Pick<ReturnType<typeof openStore>, "lookup" | "register" | "delete"> = openStore,
): ExecChatAllowAllStore {
  const cache = new Map<string, boolean>();
  let store: ReturnType<typeof open> | undefined;
  const current = () => (store ??= open());
  return {
    async get(sessionKey) {
      const cached = cache.get(sessionKey);
      if (cached !== undefined) {
        return cached;
      }
      const allowAll = (await current().lookup(sessionKey)) !== undefined;
      cache.set(sessionKey, allowAll);
      return allowAll;
    },
    async set(sessionKey, allowAll) {
      if (allowAll) {
        await current().register(sessionKey, { at: Date.now() });
      } else {
        await current().delete(sessionKey);
      }
      cache.set(sessionKey, allowAll);
    },
  };
}

export const execChatAllowAll = createExecChatAllowAllStore();

/**
 * The key the switch is stored under: the canonical session-store key, as `exec.approval.chat.set`
 * resolves it. Without a config (or when the key cannot be resolved) the trimmed key as given.
 */
export function chatAllowAllKey(
  sessionKey: string | null | undefined,
  config?: OpenClawConfig,
  agentId?: string | null,
): string {
  const raw = sessionKey?.trim() ?? "";
  if (!raw || !config) {
    return raw;
  }
  try {
    return resolveSessionStoreKey({
      cfg: config,
      sessionKey: raw,
      ...(agentId?.trim() ? { storeAgentId: agentId.trim() } : {}),
    });
  } catch {
    return raw;
  }
}

/** Chat keys whose switch a committed session change ends: delete, or a new session id. */
export function chatAllowAllKeysEndedBy(mutation: SessionIdentityMutation): readonly string[] {
  if (mutation.kind === "delete") {
    return mutation.previous.sessionKeys;
  }
  if (
    (mutation.kind === "reset" || mutation.kind === "replace") &&
    mutation.previous.sessionId !== mutation.current.sessionId
  ) {
    return mutation.previous.sessionKeys;
  }
  return [];
}

let unsubscribeSessionChanges: (() => void) | undefined;

/** Switches the chat off when its conversation ends (reset to a new session, or deletion). */
export function clearExecChatAllowAllOnSessionEnd(
  store: ExecChatAllowAllStore = execChatAllowAll,
  log?: (message: string) => void,
): () => void {
  unsubscribeSessionChanges?.();
  const unsubscribe = onSessionIdentityMutation((mutation) => {
    for (const key of chatAllowAllKeysEndedBy(mutation)) {
      void (async () => {
        if (await store.get(key)) {
          await store.set(key, false);
          log?.(`exec approvals: allow all in chat off (${mutation.kind}): session=${key}`);
        }
      })().catch(() => {
        // Best effort: the next reset or delete of the chat tries again.
      });
    }
  });
  unsubscribeSessionChanges = unsubscribe;
  return () => {
    unsubscribe();
    if (unsubscribeSessionChanges === unsubscribe) {
      unsubscribeSessionChanges = undefined;
    }
  };
}

/**
 * Called once a request is registered: approves it once when its chat allows all commands.
 * Returns true when it did, so the card is not delivered.
 */
export async function allowExecInChatIfOn(params: {
  manager: Pick<ExecApprovalManager, "resolve">;
  record: {
    id: string;
    request: {
      sessionKey?: string | null;
      agentId?: string | null;
      ask?: string | null;
      unavailableDecisions?: readonly string[] | null;
    };
  };
  automation: boolean;
  store?: ExecChatAllowAllStore;
  /** Resolves the request's chat to the key `exec.approval.chat.set` stored. */
  config?: OpenClawConfig;
}): Promise<boolean> {
  const sessionKey = chatAllowAllKey(
    params.record.request.sessionKey,
    params.config,
    params.record.request.agentId,
  );
  if (params.automation || !sessionKey) {
    return false;
  }
  const store = params.store ?? execChatAllowAll;
  try {
    if (!(await store.get(sessionKey))) {
      return false;
    }
  } catch {
    // An unreadable switch asks, as before.
    return false;
  }
  const allowed = resolveExecApprovalRequestAllowedDecisions({
    ask: params.record.request.ask ?? null,
    unavailableDecisions: params.record.request.unavailableDecisions ?? null,
  });
  if (!allowed.includes("allow-once")) {
    return false;
  }
  return await params.manager.resolve(params.record.id, "allow-once", EXEC_CHAT_ALLOW_ALL_RESOLVER);
}

type ExecRequest = {
  sessionKey?: string | null;
  agentId?: string | null;
  ask?: string | null;
  unavailableDecisions?: readonly string[] | null;
  cronExecutionSource?: unknown;
};

/** What `exec.approval.chat.set` needs to approve a chat's waiting cards when it is switched on. */
export type ExecChatAllowAllPending = {
  manager: Pick<ExecApprovalManager, "listPendingRecords" | "resolve">;
  /** Channel forwarders and pushes that close the card elsewhere; best effort. */
  onResolved?: (event: {
    id: string;
    decision: "allow-once";
    resolvedBy: string;
    ts: number;
    request: ExecApprovalRecord["request"];
  }) => Promise<void> | void;
};

/**
 * Approves once each pending, non-automation exec approval of the chat whose cards allow it, as
 * Allow once on each card would: the resolved event closes the cards in every client.
 */
export async function approvePendingExecInChat(params: {
  pending: ExecChatAllowAllPending;
  sessionKey: string;
  /** Resolves each waiting card's chat to the same canonical key as `sessionKey`. */
  config?: OpenClawConfig;
  context: Pick<GatewayRequestContext, "broadcast" | "broadcastToConnIds" | "logGateway"> &
    Partial<
      Pick<
        GatewayRequestContext,
        "getApprovalClientConnIds" | "approvalEvents" | "approvalWebPushDelivery"
      >
    >;
}): Promise<string[]> {
  const chat = chatAllowAllKey(params.sessionKey, params.config);
  const approved: string[] = [];
  for (const record of await params.pending.manager.listPendingRecords()) {
    const request = record.request as ExecRequest;
    if (
      !chat ||
      chatAllowAllKey(request.sessionKey, params.config, request.agentId) !== chat ||
      request.cronExecutionSource ||
      !resolveExecApprovalRequestAllowedDecisions({
        ask: request.ask ?? null,
        unavailableDecisions: request.unavailableDecisions ?? null,
      }).includes("allow-once") ||
      !(await params.pending.manager.resolve(record.id, "allow-once", EXEC_CHAT_ALLOW_ALL_RESOLVER))
    ) {
      continue;
    }
    approved.push(record.id);
    const event = {
      id: record.id,
      decision: "allow-once" as const,
      resolvedBy: EXEC_CHAT_ALLOW_ALL_RESOLVER,
      ts: Date.now(),
      request: record.request,
    };
    broadcastApprovalResolvedEvent({
      approvalKind: "exec",
      context: params.context as GatewayRequestContext,
      record,
      event,
    });
    params.context.approvalEvents?.publishResolved("exec", event as never);
    try {
      await params.pending.onResolved?.(event);
      await params.context.approvalWebPushDelivery?.handleResolved(event as never);
    } catch (error) {
      params.context.logGateway.warn(
        `exec approvals: allow all resolve follow-up failed: ${String(error)}`,
      );
    }
  }
  return approved;
}

const GetParams = Type.Object(
  {
    sessionKey: Type.String({ minLength: 1, maxLength: 512 }),
    agentId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
  },
  { additionalProperties: false },
);
const SetParams = Type.Object(
  {
    sessionKey: Type.String({ minLength: 1, maxLength: 512 }),
    agentId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    allowAll: Type.Boolean(),
  },
  { additionalProperties: false },
);

/** `exec.approval.chat.get { sessionKey }` / `exec.approval.chat.set { sessionKey, allowAll }`. */
export function createExecChatAllowAllHandlers(
  store: ExecChatAllowAllStore = execChatAllowAll,
  pending?: ExecChatAllowAllPending,
): GatewayRequestHandlers {
  clearExecChatAllowAllOnSessionEnd(store);
  return {
    "exec.approval.chat.get": async ({ params, respond, context }) => {
      if (!Value.Check(GetParams, params)) {
        respond(
          false,
          undefined,
          errorShape(ErrorCodes.INVALID_REQUEST, "exec.approval.chat.get expects { sessionKey }"),
        );
        return;
      }
      const target = resolveRequestedSessionStoreTarget(
        context.getRuntimeConfig(),
        params.sessionKey,
        params.agentId,
      );
      if (!target.ok) {
        respond(false, undefined, target.error);
        return;
      }
      try {
        const allowAll = await store.get(target.value.sessionKey);
        respond(true, { sessionKey: target.value.sessionKey, allowAll });
      } catch (error) {
        respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, String(error)));
      }
    },
    "exec.approval.chat.set": async ({ params, respond, context }) => {
      if (!Value.Check(SetParams, params)) {
        respond(
          false,
          undefined,
          errorShape(
            ErrorCodes.INVALID_REQUEST,
            "exec.approval.chat.set expects { sessionKey, allowAll }",
          ),
        );
        return;
      }
      const target = resolveRequestedSessionStoreTarget(
        context.getRuntimeConfig(),
        params.sessionKey,
        params.agentId,
      );
      if (!target.ok) {
        respond(false, undefined, target.error);
        return;
      }
      try {
        await store.set(target.value.sessionKey, params.allowAll);
        // Cards already waiting in this chat get the same answer a new command would.
        const approved =
          params.allowAll && pending
            ? await approvePendingExecInChat({
                pending,
                sessionKey: target.value.sessionKey,
                config: context.getRuntimeConfig(),
                context,
              })
            : [];
        context.logGateway.info(
          `exec approvals: allow all in chat ${params.allowAll ? "on" : "off"}: session=${target.value.sessionKey}` +
            (approved.length > 0 ? ` approved=${approved.length}` : ""),
        );
        respond(true, {
          sessionKey: target.value.sessionKey,
          allowAll: params.allowAll,
          ...(approved.length > 0 ? { approved: approved.length } : {}),
        });
      } catch (error) {
        respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, String(error)));
      }
    },
  };
}
