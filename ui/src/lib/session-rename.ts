import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { isCronSessionDisplayKey } from "../../../src/shared/session-list-visibility.ts";
import type { GatewaySessionRow } from "../api/types.ts";
import { parseAgentSessionKey } from "./sessions/session-key.ts";

export function resolveSessionRenameValue(
  row: Pick<GatewaySessionRow, "key" | "label" | "displayName" | "derivedTitle" | "worktree">,
): string {
  const label = normalizeOptionalString(row.label);
  // Dashboard titles are editable session text; channel/account decoration is not.
  // Fork: so is the title of a chat imported from a catalog (Claude Desktop/Code), shown in the tree.
  // Fork: and an automation (cron) chat shows the job's name in the tree/header, so the rename field
  // opens with it instead of blank — same as the display name resolves it from displayName/derivedTitle.
  const rest = parseAgentSessionKey(row.key)?.rest;
  const hasGeneratedTitle =
    rest?.startsWith("dashboard:") ||
    rest?.startsWith("catalog-import:") ||
    isCronSessionDisplayKey(row.key);
  const generatedTitle = hasGeneratedTitle
    ? (normalizeOptionalString(row.displayName) ??
      (row.worktree ? undefined : normalizeOptionalString(row.derivedTitle)))
    : undefined;
  return label ?? generatedTitle ?? "";
}

export function resolveSessionRenamePatch(
  value: string,
  initialValue: string,
  storedLabel: string | undefined,
): { label: string | null } | null {
  const label = normalizeOptionalString(value) ?? null;
  // Merely accepting a generated title must not freeze it as a manual label.
  return label === (normalizeOptionalString(initialValue) ?? null) ||
    label === (normalizeOptionalString(storedLabel) ?? null)
    ? null
    : { label };
}
