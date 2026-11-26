import { resolveSessionIdentityFromMeta } from "@openclaw/acp-core/runtime/session-identity";
import type {
  AcpRuntime,
  AcpRuntimeHandle,
  AcpRuntimeStatus,
} from "@openclaw/acp-core/runtime/types";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { withAcpRuntimeErrorBoundary } from "../runtime/errors.js";
import { resolveManagerRuntimeCapabilities } from "./manager.runtime-controls.js";
import type { ManagerRuntimeHandleCache } from "./manager.runtime-handle-cache.js";
import type {
  AcpSessionStatus,
  EnsureManagerRuntimeHandle,
  ReconcileManagerRuntimeSessionIdentifiers,
  ResolveManagerSessionAsync,
} from "./manager.types.js";
import {
  acpSessionActorKey,
  assertCurrentAcpActor,
  requireReadySessionMeta,
  resolveAcpSessionTarget,
} from "./manager.utils.js";
import { resolveRuntimeOptionsFromMeta } from "./runtime-options.js";

/**
 * Fork: the runtime status of a session with a live runtime handle (its running turn's, else the
 * cached one), read without queueing on the session actor. `getSessionStatus` waits for the actor,
 * which a running turn holds to its end, so status reads (an ACP agent's advertised models for the
 * Control UI's model picker) waited minutes. Undefined when no runtime is attached or it cannot
 * report status; read-only, so it does not reconcile identifiers or touch session metadata.
 */
export async function peekManagerLiveRuntimeStatus(
  params: { cfg: OpenClawConfig; sessionKey: string; agentId?: string; signal?: AbortSignal },
  activeTurns: ReadonlyMap<string, { runtime: AcpRuntime; handle: AcpRuntimeHandle }>,
  runtimeHandles: Pick<ManagerRuntimeHandleCache, "get">,
): Promise<AcpRuntimeStatus | undefined> {
  const target = resolveAcpSessionTarget(params);
  const live = activeTurns.get(acpSessionActorKey(target)) ?? runtimeHandles.get(target);
  if (!live?.runtime.getStatus || params.signal?.aborted) {
    return undefined;
  }
  const signal = params.signal;
  return await live.runtime.getStatus({ handle: live.handle, ...(signal ? { signal } : {}) });
}

export async function runManagerGetSessionStatus(params: {
  assertActive?: () => void;
  cfg: OpenClawConfig;
  sessionKey: string;
  agentId: string;
  signal?: AbortSignal;
  throwIfAborted: (signal?: AbortSignal) => void;
  resolveSession: ResolveManagerSessionAsync;
  ensureRuntimeHandle: EnsureManagerRuntimeHandle;
  reconcileRuntimeSessionIdentifiers: ReconcileManagerRuntimeSessionIdentifiers;
  isCurrentActor?: () => boolean;
}): Promise<AcpSessionStatus> {
  const isCurrentActor = params.isCurrentActor ?? (() => true);
  const assertCurrent = () => {
    assertCurrentAcpActor(isCurrentActor(), params.sessionKey);
    params.assertActive?.();
    params.throwIfAborted(params.signal);
  };
  assertCurrent();
  const resolution = await params.resolveSession({
    cfg: params.cfg,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    assertCurrent,
  });
  assertCurrent();
  const resolvedMeta = requireReadySessionMeta(resolution);
  const {
    runtime,
    handle,
    meta: initialMeta,
  } = await params.ensureRuntimeHandle({
    assertActive: params.assertActive,
    cfg: params.cfg,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    meta: resolvedMeta,
    isCurrentActor,
  });
  params.assertActive?.();
  const capabilities = await resolveManagerRuntimeCapabilities({ runtime, handle });
  assertCurrentAcpActor(isCurrentActor(), params.sessionKey);
  let runtimeStatus: AcpRuntimeStatus | undefined;
  if (runtime.getStatus) {
    runtimeStatus = await withAcpRuntimeErrorBoundary({
      run: async () => {
        params.throwIfAborted(params.signal);
        params.assertActive?.();
        const status = await runtime.getStatus!({
          handle,
          ...(params.signal ? { signal: params.signal } : {}),
        });
        params.throwIfAborted(params.signal);
        return status;
      },
      fallbackCode: "ACP_TURN_FAILED",
      fallbackMessage: "Could not read ACP runtime status.",
    });
  }
  assertCurrentAcpActor(isCurrentActor(), params.sessionKey);
  const reconciledSession = await params.reconcileRuntimeSessionIdentifiers({
    cfg: params.cfg,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    runtime,
    handle,
    meta: initialMeta,
    runtimeStatus,
    failOnStatusError: true,
    isCurrentActor,
  });
  const meta = reconciledSession.meta;
  const identity = resolveSessionIdentityFromMeta(meta);
  return {
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    backend: reconciledSession.handle.backend || meta.backend,
    agent: meta.agent,
    ...(identity ? { identity } : {}),
    state: meta.state,
    mode: meta.mode,
    runtimeOptions: resolveRuntimeOptionsFromMeta(meta),
    capabilities,
    runtimeStatus: reconciledSession.runtimeStatus,
    lastActivityAt: meta.lastActivityAt,
    lastError: meta.lastError,
  };
}
