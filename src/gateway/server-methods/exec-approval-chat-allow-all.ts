// Fork: "Allow all in this chat" for exec approvals (models that run inside OpenClaw, Claude CLI
// under OpenClaw's prompts; ACP agents have their own switch in acpx). While it is on for a chat,
// a command that would ask there is approved once without a card, as if the user pressed
// Allow once: exec policy, deny rules, sandbox and the session's filesystem boundary stay as they
// are, automation (cron) cards still ask, and nothing is added to the allowlist. Stored per chat in
// the core state store, so it survives a Gateway restart; switching it on takes operator.admin
// (the bar of the Full permission mode), reading it operator.read.
import { Type } from "typebox";
import { Value } from "typebox/value";
import { ErrorCodes, errorShape } from "../../../packages/gateway-protocol/src/index.js";
import { resolveExecApprovalRequestAllowedDecisions } from "../../infra/exec-approvals.js";
import { createCorePluginStateKeyedStore } from "../../plugin-state/plugin-state-store.js";
import type { ExecApprovalManager } from "../exec-approval-manager.js";
import { resolveRequestedSessionStoreTarget } from "../session-store-key.js";
import type { GatewayRequestHandlers } from "./types.js";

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
 * Called once a request is registered: approves it once when its chat allows all commands.
 * Returns true when it did, so the card is not delivered.
 */
export async function allowExecInChatIfOn(params: {
  manager: Pick<ExecApprovalManager, "resolve">;
  record: {
    id: string;
    request: {
      sessionKey?: string | null;
      ask?: string | null;
      unavailableDecisions?: readonly string[] | null;
    };
  };
  automation: boolean;
  store?: ExecChatAllowAllStore;
}): Promise<boolean> {
  const sessionKey = params.record.request.sessionKey?.trim();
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
): GatewayRequestHandlers {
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
        context.logGateway.info(
          `exec approvals: allow all in chat ${params.allowAll ? "on" : "off"}: session=${target.value.sessionKey}`,
        );
        respond(true, { sessionKey: target.value.sessionKey, allowAll: params.allowAll });
      } catch (error) {
        respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, String(error)));
      }
    },
  };
}
