// Fork (F113): the chat-upload size limit is the Gateway env var OPENCLAW_CHAT_UPLOAD_MAX_MB, applied
// without a restart (config-reload-fork-env.ts). This control edits it from the config page; the backend
// reads it on the next upload. 0 or empty means no limit — only the Gateway's free disk space bounds a file.
export const CHAT_UPLOAD_MAX_MB_ENV = "OPENCLAW_CHAT_UPLOAD_MAX_MB";

/**
 * Config patch for the chat-upload size limit in whole MB. A positive number sets the limit as a string
 * env var; 0, a negative number or null clears it (null removes the override, leaving only disk space).
 */
export function buildChatUploadMaxMbPatch(mb: number | null) {
  const value = mb !== null && Number.isFinite(mb) && mb > 0 ? String(Math.floor(mb)) : null;
  return { env: { vars: { [CHAT_UPLOAD_MAX_MB_ENV]: value } } };
}

/** Reads the current limit (whole MB) from a config env.vars value, or null when unset or unreadable. */
export function readChatUploadMaxMb(raw: unknown): number | null {
  if (typeof raw !== "string") {
    return null;
  }
  const mb = Number(raw.trim());
  return Number.isFinite(mb) && mb > 0 ? Math.floor(mb) : null;
}
