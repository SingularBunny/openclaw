/**
 * Fork: a chat forked from another chat is the operator's own conversation, so it can be pinned
 * right away instead of first being moved to the top level. Agent-spawned and subagent rows are
 * filtered out before this check.
 */
export function isForkedChatRow(row: {
  forkSource?: { sessionKey: string } | null;
  forkedFromParent?: boolean;
}): boolean {
  return Boolean(row.forkSource?.sessionKey) || row.forkedFromParent === true;
}
