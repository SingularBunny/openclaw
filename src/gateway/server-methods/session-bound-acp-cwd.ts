import { readAcpSessionMetaAsync } from "../../acp/runtime/session-meta.js";
import { resolveAgentRunCwd } from "../../agents/agent-scope.js";
import { resolveAgentEntry } from "../../agents/agent-scope-config.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { getSessionBindingService } from "../../infra/outbound/session-binding-service.js";
import { isAcpSessionKey } from "../../sessions/session-key-utils.js";
import { resolveUserPath } from "../../utils.js";
import { resolveSessionBrowseRoots } from "./session-file-browse-roots.js";

/**
 * Fork (F108): the working directory of the ACP session bound to a Control UI chat (`/acp spawn
 * <agent> --bind here`, any ACP agent). The bound agent answers in the chat with paths relative to
 * its own cwd, which can differ from the chat's workspace. Undefined when the chat is not bound,
 * the bound session has no recorded cwd, or the lookup fails.
 */
export async function resolveBoundAcpSessionCwd(params: {
  cfg: OpenClawConfig;
  sessionKey: string | undefined;
  agentId?: string;
}): Promise<string | undefined> {
  const sessionKey = params.sessionKey?.trim();
  if (!sessionKey) {
    return undefined;
  }
  // `--bind here` binds the webchat conversation under the chat's session key (as acpx reads it).
  const conversationIds = sessionKey.startsWith("agent:")
    ? [sessionKey]
    : [sessionKey, `agent:${params.agentId ?? "main"}:${sessionKey}`];
  try {
    const service = getSessionBindingService();
    for (const conversationId of conversationIds) {
      const binding = await service.resolveByConversationAsync({
        channel: "webchat",
        accountId: "default",
        conversationId,
      });
      const target = binding?.targetSessionKey?.trim();
      if (!target || !isAcpSessionKey(target)) {
        continue;
      }
      const meta = await readAcpSessionMetaAsync({ cfg: params.cfg, sessionKey: target });
      return meta?.runtimeOptions?.cwd?.trim() || meta?.cwd?.trim() || undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** The agent's `agents.entries.<id>.acp.cwd`, where its ACP sessions start without `--cwd`. */
export function resolveAgentAcpSpawnCwd(cfg: OpenClawConfig, agentId: string): string | undefined {
  // Fork (N29): the per-agent ACP cwd moved into the acpx plugin's own config
  // (plugins.entries.acpx.config.agents.<id>.cwd); read it first and fall back to the legacy
  // core path (agents.entries.<id>.acp.cwd) so un-migrated configs still work.
  const acpxAgents = (
    cfg?.plugins?.entries?.acpx as
      | { config?: { agents?: Record<string, { cwd?: string } | undefined> } }
      | undefined
  )?.config?.agents;
  const configured = (
    acpxAgents?.[agentId]?.cwd ?? resolveAgentEntry(cfg, agentId)?.acp?.cwd
  )?.trim();
  return configured ? resolveUserPath(configured) : undefined;
}

/**
 * Fork (F34, F108): the session's browse roots: bound ACP cwd, the agent's configured ACP working
 * folder (`agents.entries.<id>.acp.cwd`, for replies of an ACP agent no longer bound), agent run
 * cwd, session cwd.
 */
export async function resolveSessionFolderBrowseRoots(params: {
  cfg: OpenClawConfig;
  sessionKey: string | undefined;
  agentId: string;
  root: string | undefined;
  spawnedCwd: string | undefined;
}): Promise<string[]> {
  return resolveSessionBrowseRoots({
    root: params.root,
    acpCwd: await resolveBoundAcpSessionCwd(params),
    acpSpawnCwd: resolveAgentAcpSpawnCwd(params.cfg, params.agentId),
    runCwd: resolveAgentRunCwd(params.cfg, params.agentId),
    spawnedCwd: params.spawnedCwd,
  });
}
