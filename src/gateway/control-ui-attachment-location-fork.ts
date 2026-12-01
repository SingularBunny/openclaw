// Fork (F111): "open file location" of a chat attachment. The file is opened under the same policy as
// its bytes, so only what the chat may already read has a folder to open; the client names no path.
import path from "node:path";
import { openAssistantMedia } from "./control-ui-assistant-media-read.js";
import { execOpenPath, resolveOpenPathCommand } from "./server-methods/open-path.js";

export async function revealAssistantMedia(
  source: string,
  policy: Parameters<typeof openAssistantMedia>[1],
  assertCurrent: () => void,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const media = await openAssistantMedia(source, policy, undefined, assertCurrent);
    const folder = path.dirname(media.opened.realPath);
    await media.opened.handle.close().catch(() => {});
    media.assertSourceCurrent();
    await execOpenPath(resolveOpenPathCommand(folder));
    return { ok: true };
  } catch {
    return { ok: false, error: "The folder of this file could not be opened." };
  }
}
