// Fork (F113): a chat attachment of any size. The browser streams it to the Gateway's media folder and
// sends a reference; the model gets the path, never the bytes.
import { stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { formatDiskSpaceBytes, tryReadDiskSpace } from "../infra/disk-space.js";
import { registerForkFeature } from "../infra/fork-features.js";
import { getMediaDir, resolveMediaBufferPath, saveMediaStream } from "../media/store.js";
import { sendJson } from "./http-common.js";
import { rejectDisabledGatewayUpload } from "./http-upload-policy.js";

registerForkFeature("chat-upload");

const MB = 1024 * 1024;
/** Left free on the disk after an upload, so the Gateway keeps writing its databases. */
const DISK_RESERVE_BYTES = 1024 * MB;
// saveMediaStream names every file with a random UUID, so a reference cannot be guessed.
const UPLOAD_ID_RE =
  /^(?:[^/\\\0]+---)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\.[a-z0-9]{1,16})?$/iu;

/** `OPENCLAW_CHAT_UPLOAD_MAX_MB`; undefined (the default, or 0) leaves only the free disk space. */
export function resolveChatUploadMaxBytes(
  env: NodeJS.ProcessEnv = process.env,
): number | undefined {
  const mb = Number(env.OPENCLAW_CHAT_UPLOAD_MAX_MB?.trim() || 0);
  return Number.isFinite(mb) && mb > 0 ? Math.floor(mb * MB) : undefined;
}

export async function handleChatUpload(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<void> {
  if (rejectDisabledGatewayUpload(res, true)) {
    return;
  }
  const limit = resolveChatUploadMaxBytes();
  const declared = Number(req.headers["content-length"]);
  const refuse = (status: number, error: string) => {
    res.setHeader("Connection", "close");
    sendJson(res, status, { error });
  };
  const tooLarge = () =>
    refuse(413, `The file is larger than the ${Math.round((limit ?? 0) / MB)} MB limit.`);
  if (limit !== undefined && declared > limit) {
    tooLarge();
    return;
  }
  const free = tryReadDiskSpace(getMediaDir())?.availableBytes;
  const room = free === undefined ? undefined : free - DISK_RESERVE_BYTES;
  if (room !== undefined && (room <= 0 || declared > room)) {
    refuse(
      507,
      `Not enough disk space on the Gateway host: ${formatDiskSpaceBytes(free ?? 0)} free, 1 GB stays reserved.`,
    );
    return;
  }
  try {
    const saved = await saveMediaStream(
      req,
      req.headers["content-type"],
      "inbound",
      Math.min(limit ?? Infinity, room ?? Infinity),
      url.searchParams.get("filename")?.trim() || undefined,
    );
    sendJson(res, 200, { id: saved.id, sizeBytes: saved.size });
  } catch (error) {
    if ((error as { code?: unknown }).code === "too-large" && limit !== undefined) {
      tooLarge();
      return;
    }
    if (!res.destroyed) {
      refuse(500, "The file could not be saved on the Gateway host.");
    }
  }
}

/** The file an attachment reference names; throws for anything but an upload of this Gateway. */
export async function resolveChatUpload(
  base64: string,
): Promise<{ id: string; path: string; sizeBytes: number }> {
  const id = Buffer.from(base64, "base64").toString("utf8");
  if (UPLOAD_ID_RE.test(id)) {
    try {
      const path = await resolveMediaBufferPath(id, "inbound");
      return { id, path, sizeBytes: (await stat(path)).size };
    } catch {
      // Reported below, without saying what exists on the host.
    }
  }
  throw new Error("the uploaded file is no longer on the Gateway host; attach it again");
}
