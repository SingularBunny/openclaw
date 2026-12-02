import type { IncomingMessage } from "node:http";
// Fork (F111): "open file location" of a file the agent sent. It lives in the Gateway's store of
// outgoing media; the folder is opened on the Gateway host for the owner, never through a ticket.
import path from "node:path";
import { execOpenPath, resolveOpenPathCommand } from "./server-methods/open-path.js";

export function isManagedOutgoingRevealRequest(req: IncomingMessage, url: URL): boolean {
  return req.method === "POST" && url.searchParams.get("reveal") === "1";
}

export async function revealManagedOutgoingFile(
  filePath: string,
  assertCurrent?: () => void,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    assertCurrent?.();
    await execOpenPath(resolveOpenPathCommand(path.dirname(filePath)));
    return { ok: true };
  } catch {
    return { ok: false, error: "The folder of this file could not be opened." };
  }
}
