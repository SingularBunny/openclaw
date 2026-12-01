// Fork (F113): a file that does not fit a chat message is streamed to the Gateway's disk with progress;
// the message carries a small reference, so drafts, the queue and retries work as for any attachment.
import { CHAT_UPLOAD_MIME, CHAT_UPLOAD_QUERY } from "../../../../../src/shared/chat-upload.js";
import { normalizeBasePath } from "../../../app-route-paths.ts";
import type { ApplicationContext } from "../../../app/context.ts";
import { resolveControlUiAuthToken } from "../../../app/control-ui-auth.ts";
import { t } from "../../../i18n/index.ts";
import {
  attachmentReservationBytes,
  type ChatAttachmentLimits,
} from "./chat-attachment-admission.ts";
import { canResizeChatAttachment } from "./chat-attachment-image.ts";

export type ChatUploadTarget = { authToken?: string | null; basePath?: string };

/** The upload target of a composer outside a chat page (a new chat, the command palette). */
export function resolveChatUploadTarget(
  context: { basePath?: string; gateway: ApplicationContext["gateway"] } | undefined,
): ChatUploadTarget | undefined {
  if (!context) {
    return undefined;
  }
  const { connection, snapshot } = context.gateway;
  return {
    authToken: resolveControlUiAuthToken({
      hello: snapshot.hello,
      settings: { token: connection.token },
      password: connection.password,
    }),
    basePath: context.basePath,
  };
}

/** Whether a file has to go to disk: over its own ceiling, or past what is left of the message. */
export function needsChatUpload(
  file: File,
  limits: ChatAttachmentLimits | undefined,
  stagedBytes: number,
): boolean {
  if (!limits || file.size === 0) {
    return false;
  }
  const image = file.type.startsWith("image/");
  const ceiling = image ? limits.maxImageBytes : limits.maxBytes;
  if (file.size > ceiling) {
    return !(image && canResizeChatAttachment(file) && file.size <= limits.maxBytes);
  }
  return (
    stagedBytes + attachmentReservationBytes(file.size, file.type, limits) > limits.maxBatchBytes
  );
}

/** The files of one batch that go to disk, in the order the message's budget is used up. */
export function selectChatUploads(
  files: readonly File[],
  limits: ChatAttachmentLimits | undefined,
  stagedBytes: number,
): Set<File> {
  const uploads = new Set<File>();
  let total = stagedBytes;
  for (const file of files) {
    if (needsChatUpload(file, limits, total)) {
      uploads.add(file);
    } else {
      total += attachmentReservationBytes(file.size, file.type, limits);
    }
  }
  return uploads;
}

export function uploadChatAttachment(
  file: File,
  target: ChatUploadTarget,
  signal: AbortSignal,
  onProgress: (fraction: number) => void,
): Promise<File> {
  const query = new URLSearchParams({ [CHAT_UPLOAD_QUERY]: "1", filename: file.name });
  const url = `${normalizeBasePath(target.basePath ?? "")}/__openclaw__/assistant-media?${query}`;
  return new Promise((resolve, reject) => {
    // fetch cannot report how much of a request body is sent.
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    signal.addEventListener("abort", abort, { once: true });
    const fail = (message?: unknown) =>
      reject(
        new Error(
          typeof message === "string" && message ? message : t("chat.attachments.readFailed"),
        ),
      );
    request.open("POST", url);
    request.responseType = "json";
    const token = target.authToken?.trim();
    if (token) {
      request.setRequestHeader("Authorization", `Bearer ${token}`);
    }
    request.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(event.loaded / event.total);
      }
    });
    request.addEventListener("error", () => fail());
    request.addEventListener("abort", () => fail());
    request.addEventListener("load", () => {
      const reply = request.response as { id?: unknown; error?: unknown } | null;
      if (request.status === 200 && typeof reply?.id === "string") {
        resolve(new File([reply.id], file.name, { type: CHAT_UPLOAD_MIME }));
      } else {
        fail(reply?.error);
      }
    });
    request.addEventListener("loadend", () => signal.removeEventListener("abort", abort));
    request.send(file);
  });
}
