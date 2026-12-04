import fs from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
// Fork (F111): "open file location" of a file the agent sent. It opens the folder where the agent
// saved the file; only when that path is gone does it fall back to the Gateway's outgoing media
// store. The folder is opened on the Gateway host for the owner, never through a ticket.
import path from "node:path";
import { authorizeControlUiReadRequestOrReply } from "./http-auth-utils.js";
import { sendJson } from "./http-common.js";
import type { GatewayHttpRequestAuthOptions } from "./http-request-authority.js";
import type { ManagedImageRecord } from "./managed-image-record-store.types.js";
import { execOpenPath, resolveOpenPathCommand } from "./server-methods/open-path.js";

export function isManagedOutgoingRevealRequest(req: IncomingMessage, url: URL): boolean {
  return req.method === "POST" && url.searchParams.get("reveal") === "1";
}

/**
 * The folder to reveal for an agent-sent file: the folder of the agent's own source file when it
 * still exists, otherwise the folder of the Gateway's stored copy (hashed name) as a fallback.
 */
export async function resolveManagedOutgoingRevealFolder(
  record: ManagedImageRecord,
  storePath: string,
): Promise<string> {
  const sourcePath = record.original.sourcePath;
  if (sourcePath && path.isAbsolute(sourcePath)) {
    try {
      await fs.stat(sourcePath);
      return path.dirname(sourcePath);
    } catch {
      // The agent's file moved or was deleted; fall back to the store copy below.
    }
  }
  return path.dirname(storePath);
}

export async function revealManagedOutgoingFile(
  record: ManagedImageRecord,
  storePath: string,
  assertCurrent?: () => void,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    assertCurrent?.();
    const folder = await resolveManagedOutgoingRevealFolder(record, storePath);
    await execOpenPath(resolveOpenPathCommand(folder));
    return { ok: true };
  } catch {
    return { ok: false, error: "The folder of this file could not be opened." };
  }
}

/**
 * The owner's browser holds no shared secret: it is a paired device, authorized the way the Control
 * UI reads assistant media (and opens the folder of a local file). Opening a folder on the Gateway
 * host requires operator.admin. Returns the request's currency check, or null once replied.
 */
export async function authorizeManagedOutgoingReveal(
  req: IncomingMessage,
  res: ServerResponse,
  opts: GatewayHttpRequestAuthOptions,
): Promise<(() => void) | null> {
  const requestAuth = await authorizeControlUiReadRequestOrReply({
    ...opts,
    req,
    res,
    allowQueryToken: false,
    requiredOperatorMethod: "chat.history",
  });
  if (!requestAuth) {
    return null;
  }
  if (!requestAuth.operatorScopes.includes("operator.admin")) {
    sendJson(res, 403, {
      ok: false,
      error: "Opening a folder on the Gateway host requires operator.admin",
    });
    return null;
  }
  return requestAuth.assertCurrent;
}
