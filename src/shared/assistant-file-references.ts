/**
 * Fork (N57): a claude-cli agent "sends" a file by saving it to disk and writing a `file://` path in
 * its reply. Browsers block `file://` from a web-origin UI, so the path is dead text. This extracts
 * those references so the chat can surface each as an openable card wired to the Gateway's media
 * reveal/open RPC, which authorizes the path against the assistant media roots (others simply fail).
 */
export type AssistantFileReference = {
  /** The original `file://` URI (percent-encoding preserved) for the open/reveal request. */
  uri: string;
  /** The decoded absolute path, for display and basename. */
  path: string;
  /** The file's basename, shown on the card. */
  fileName: string;
};

// file:// followed by an absolute path. Stop at whitespace, a backtick, quotes, or closing brackets
// so a path inside prose or `code` spans is captured without trailing markup.
const FILE_URI_RE = /file:\/\/(\/[^\s`<>"')\]]+)/gu;

export function extractAssistantFileReferences(text: string): AssistantFileReference[] {
  if (!text || !text.includes("file://")) {
    return [];
  }
  const out: AssistantFileReference[] = [];
  const seen = new Set<string>();
  FILE_URI_RE.lastIndex = 0;
  for (let match = FILE_URI_RE.exec(text); match !== null; match = FILE_URI_RE.exec(text)) {
    // Drop trailing sentence punctuation that is not part of a real filename.
    const rawPath = (match[1] ?? "").replace(/[.,;:!?]+$/u, "");
    if (!rawPath || rawPath === "/") {
      continue;
    }
    let path: string;
    try {
      path = decodeURIComponent(rawPath);
    } catch {
      path = rawPath;
    }
    const fileName = path.slice(path.lastIndexOf("/") + 1);
    if (!fileName || seen.has(path)) {
      continue;
    }
    seen.add(path);
    out.push({ uri: `file://${rawPath}`, path, fileName });
  }
  return out;
}
