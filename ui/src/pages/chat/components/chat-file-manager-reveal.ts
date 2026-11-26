import type {
  SessionsFilesRevealParams,
  SessionsFilesRevealResult,
} from "../../../../../packages/gateway-protocol/src/index.js";
import { canCallGatewayMethod } from "../../../lib/gateway-methods.ts";
import { parseAgentSessionKey } from "../../../lib/sessions/session-key.ts";
import { setChatError } from "../chat-history-state.ts";
import type { ChatPageHost } from "../chat-state-host.ts";
import { resolveSessionWorkspaceRevealTarget } from "./chat-session-workspace-fork.ts";
import { isCurrentSessionWorkspace } from "./chat-session-workspace-state.ts";
import type { SidebarContent } from "./chat-sidebar-content-types.ts";

const REVEAL_METHOD = "sessions.files.reveal";
const OUTSIDE_SESSION_FOLDERS = "This file is outside the session's folders.";

/**
 * Where `sessions.files.reveal` finds a file: `root` null for the session workspace, else one of
 * its browse roots (sessions.files.list `roots`), with `path` relative to that folder.
 */
export type FileManagerRevealTarget = { root: string | null; path: string };

/**
 * Fork (F96): the reveal params for a file, from its absolute path when the reader knows it (the
 * root-relative `path` of a file in a browse root would name a workspace folder). "unknown" while
 * the session's folders are not listed yet; null for a file outside all of them, which the
 * Gateway refuses to reveal.
 */
export function fileManagerRevealTarget(
  roots: readonly string[] | null,
  path: string,
  absolutePath?: string,
): FileManagerRevealTarget | "unknown" | null {
  const target = resolveSessionWorkspaceRevealTarget(roots, absolutePath || path);
  if (target.kind === "unknown") {
    return "unknown";
  }
  return target.kind === "folder" && target.relativePath
    ? { root: target.root, path: target.relativePath }
    : null;
}

/** The file a preview shows: a text reader, or the card of a file it cannot preview inline. */
function revealableFile(content: SidebarContent): { path: string; absolutePath?: string } | null {
  if (content.kind === "file") {
    return content.path ? { path: content.path, absolutePath: content.absolutePath } : null;
  }
  if (content.kind === "markdown" && content.fileDownload?.path) {
    return { path: content.fileDownload.path, absolutePath: content.file?.absolutePath };
  }
  return null;
}

function currentRoots(host: ChatPageHost): readonly string[] | null {
  const workspace = host.sessionWorkspaceState;
  return workspace && isCurrentSessionWorkspace(host, workspace) ? (workspace.roots ?? null) : null;
}

/** The session's folders, listed once when no listing has told them yet (as "Show in Files"). */
async function loadRoots(host: ChatPageHost): Promise<readonly string[]> {
  const workspace = host.sessionWorkspaceState;
  const known = currentRoots(host);
  if (known || !workspace) {
    return known ?? [];
  }
  const files = await host.sessions.listFiles(workspace.sessionKey, {
    agentId: workspace.agentId,
    path: "",
  });
  const roots = files?.roots ?? (files?.root ? [files.root] : []);
  if (isCurrentSessionWorkspace(host, workspace)) {
    workspace.roots = roots;
  }
  return roots;
}

/**
 * Fork: "Open folder in file manager" for a file the Gateway can reveal: one in the session
 * workspace or (F96) in one of its browse roots, from the text reader or the card of a file it
 * cannot preview. The Gateway opens the folder on its own host, so the button is offered only to
 * an admin client; a file outside the session's folders keeps just Download and Copy path.
 */
export function fileManagerRevealer(
  host: ChatPageHost,
  content: SidebarContent,
): ((path: string) => void) | null {
  const file = revealableFile(content);
  if (!file) {
    return null;
  }
  const snapshot = {
    client: host.client,
    hello: host.hello,
    phase: host.connected ? ("connected" as const) : ("offline" as const),
  };
  if (!canCallGatewayMethod(snapshot, REVEAL_METHOD, "operator.admin")) {
    return null;
  }
  if (!fileManagerRevealTarget(currentRoots(host), file.path, file.absolutePath)) {
    return null;
  }
  return (path: string) => {
    const client = host.client;
    const sessionKey = host.sessionKey;
    if (!client || !sessionKey) {
      return;
    }
    const absolutePath = path === file.path ? file.absolutePath : undefined;
    void (async () => {
      let target = fileManagerRevealTarget(currentRoots(host), path, absolutePath);
      if (target === "unknown") {
        target = fileManagerRevealTarget(await loadRoots(host), path, absolutePath);
      }
      if (!target || target === "unknown") {
        setChatError(host, OUTSIDE_SESSION_FOLDERS);
        return;
      }
      const agentId = parseAgentSessionKey(sessionKey)?.agentId;
      const params: SessionsFilesRevealParams = {
        key: sessionKey,
        ...(agentId ? { agentId } : {}),
        path: target.path,
        ...(target.root ? { root: target.root } : {}),
      };
      const result = await client.request<SessionsFilesRevealResult>(REVEAL_METHOD, params);
      if (!result.ok) {
        setChatError(host, result.error ?? "Failed to open the folder.");
      }
    })().catch((error: unknown) => setChatError(host, String(error)));
  };
}
