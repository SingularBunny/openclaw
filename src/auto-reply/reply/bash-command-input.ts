/**
 * Keeps Markdown image prefixes (`![alt](url)`) and reference-style `!<digits>`
 * tokens out of bash shorthand. A bang immediately followed by a digit is a
 * reference such as a GitLab merge-request id (`!9962`), never a shell command
 * (commands do not start with a digit), so it must reach the agent as text.
 */
export function isBangCommandInput(text?: string): boolean {
  const body = text?.trimStart() ?? "";
  return (
    body.startsWith("!") &&
    !/^!\d/.test(body) &&
    !/^!\[[^\r\n]*\](?:\(|\[)/.test(body)
  );
}
