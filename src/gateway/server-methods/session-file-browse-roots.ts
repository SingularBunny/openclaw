import { stat } from "node:fs/promises";
import path from "node:path";

/**
 * Fork (F34): folders the Files panel may browse besides the session workspace. A project agent's
 * workspace and the folder its CLI runs in (agents.list[].cwd, or the session's own cwd) can differ,
 * so files the agent reads and writes there lie outside the workspace and "Show in Files" had no
 * folder to open. Returned in sessions.files.list `roots` and accepted back as its `root` param;
 * browsing one still needs the session's host-read authority.
 * Fork (F108): `acpCwd`, the cwd of the ACP session bound to the chat, comes first; then
 * `acpSpawnCwd`, the agent's configured ACP working folder, so links in replies of an ACP agent
 * resolve after the chat was handed back and the binding is gone.
 */
export function resolveSessionBrowseRoots(params: {
  root: string | undefined;
  runCwd?: string | undefined;
  spawnedCwd?: string | undefined;
  acpCwd?: string | undefined;
  acpSpawnCwd?: string | undefined;
  /** Fork: folders the owner declares for the agent (agents.entries.<id>.fileRoots). */
  extraRoots?: readonly string[] | undefined;
}): string[] {
  if (!params.root) {
    return [];
  }
  const root = path.resolve(params.root);
  const roots: string[] = [];
  for (const candidate of [
    params.acpCwd,
    params.acpSpawnCwd,
    params.runCwd,
    params.spawnedCwd,
    ...(params.extraRoots ?? []),
  ]) {
    const trimmed = candidate?.trim();
    if (!trimmed || !path.isAbsolute(trimmed)) {
      continue;
    }
    const resolved = path.resolve(trimmed);
    const relative = path.relative(root, resolved);
    const insideRoot =
      relative === "" ||
      (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
    if (!insideRoot && !roots.includes(resolved)) {
      roots.push(resolved);
    }
  }
  return roots;
}

/**
 * The folder one sessions.files.list request browses: the workspace, or one of `browseRoots` when the
 * session may read outside its workspace (host-read authority, as for out-of-root files).
 */
export async function selectSessionBrowseRoot(params: {
  requested: string | undefined;
  root: string | undefined;
  browseRoots: readonly string[];
  authorize: () => Promise<boolean>;
}): Promise<
  | { kind: "ok"; root?: string }
  | { kind: "denied" }
  | { kind: "session_root_unavailable"; message: string }
> {
  const requested = params.requested?.trim();
  if (!requested || requested === params.root) {
    return { kind: "ok" };
  }
  if (!params.browseRoots.includes(requested)) {
    return {
      kind: "session_root_unavailable",
      message: "this folder is not available for the session",
    };
  }
  if (!(await params.authorize())) {
    return { kind: "denied" };
  }
  return { kind: "ok", root: requested };
}

async function isFile(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

/**
 * Fork (F108): a relative `path` missing from the session workspace, found in one of its browse
 * roots instead (the bound ACP agent's cwd first). An ACP agent or the run cwd links files relative
 * to its own folder, so a link in its reply named a file the workspace does not have. Only under
 * the same host-read authority as files outside the workspace; absolute and `~` paths and files the
 * workspace has are left alone. First hit wins.
 */
export async function findSessionFileInBrowseRoots(params: {
  path: string;
  browseRoots: readonly string[];
  authorize: () => Promise<boolean>;
}): Promise<{ root: string; path: string } | undefined> {
  const requested = params.path.trim();
  if (
    !requested ||
    params.browseRoots.length === 0 ||
    path.isAbsolute(requested) ||
    /^[A-Za-z]:[\\/]/.test(requested) ||
    requested.startsWith("~")
  ) {
    return undefined;
  }
  if (!(await params.authorize())) {
    return undefined;
  }
  for (const root of params.browseRoots) {
    const candidate = path.resolve(root, requested);
    if (await isFile(candidate)) {
      return { root, path: candidate };
    }
  }
  return undefined;
}
