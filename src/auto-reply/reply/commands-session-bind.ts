import type {
  ConversationRef,
  SessionBindingBindInput,
} from "../../infra/outbound/session-binding.types.js";
import { isCronRunSessionKey } from "../../sessions/session-key-utils.js";

// N45: build the binding input for an explicit user command (`/session bind <sessionKey>`)
// that attaches the current conversation to an EXISTING session — including a stable cron
// root (`agent:<id>:cron:<jobId>`, an automation's accumulating session). Pure and gated:
//   - refuses when the feature flag (session.threadBindings.allowExplicitSessionBind) is off;
//   - refuses ephemeral per-run keys (`…:cron:…:run:…`), which are owned by an automation's
//     run lifecycle (they finish and are pruned, and each run gets a new id) — binding them
//     is unsafe. Stable roots are allowed and are what users actually want.
export function buildExplicitSessionBindInput(params: {
  enabled: boolean;
  targetSessionKey: string;
  conversation: ConversationRef;
  senderId: string;
  agentId: string;
}): { ok: false; error: string } | { ok: true; input: SessionBindingBindInput } {
  if (!params.enabled) {
    return {
      ok: false,
      error:
        "⚠️ Binding a conversation to an existing session is disabled. Enable session.threadBindings.allowExplicitSessionBind to use /session bind.",
    };
  }
  const key = params.targetSessionKey.trim();
  if (!key) {
    return { ok: false, error: "Usage: /session bind <sessionKey>" };
  }
  if (isCronRunSessionKey(key)) {
    return {
      ok: false,
      error:
        "⚠️ Cannot bind to an ephemeral cron run session (…:run:…). Use the stable session key instead.",
    };
  }
  return {
    ok: true,
    input: {
      targetSessionKey: key,
      targetKind: "session",
      conversation: params.conversation,
      placement: "current",
      metadata: {
        agentId: params.agentId,
        boundBy: params.senderId || "unknown",
        explicitUserBound: true,
      },
    },
  };
}
