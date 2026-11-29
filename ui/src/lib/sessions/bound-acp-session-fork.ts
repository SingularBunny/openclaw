// Fork (F109): an ACP session handed a chat in place (`/acp spawn <agent> --bind here`, any ACP agent) answers
// inside that chat. The Gateway marks its row with `boundToSessionKey` (src/gateway/bound-acp-session-fork.ts);
// the sidebar never lists it as a separate chat, and the chat it is bound to shows the activity instead.
// Unbound/standalone ACP sessions carry no marker and keep their rows.
import { isAcpSessionKey } from "./session-key.ts";

/** Whether a row is an ACP session bound to a chat, and so not a chat of its own. */
export function isChatBoundAcpSessionRow(row: {
  key: string;
  boundToSessionKey?: string | null;
}): boolean {
  return Boolean(row.boundToSessionKey?.trim()) && isAcpSessionKey(row.key);
}
