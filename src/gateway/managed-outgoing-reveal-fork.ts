import type { IncomingMessage, ServerResponse } from "node:http";
// Fork (F111): "open file location" of a file the agent sent. It lives in the Gateway's store of
// outgoing media; the folder is opened on the Gateway host for the owner, never through a ticket.
import path from "node:path";
import { authorizeControlUiReadRequestOrReply } from "./http-auth-utils.js";
import { sendJson } from "./http-common.js";
import type { GatewayHttpRequestAuthOptions } from "./http-request-authority.js";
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
