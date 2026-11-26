// Fork: the owner's rules and memory that Claude Code keeps (~/.claude/CLAUDE.md, the project's
// CLAUDE.md, ~/.claude/projects/<slug>/memory/MEMORY.md) for models that do not read them on their
// own: every embedded-provider run (OpenRouter, DeepSeek, Groq, Hugging Face, llama.cpp, an API
// key). Claude CLI and ACP agents read their files themselves and never come here.
//
// The files join the run's Project Context after the workspace bootstrap files, so the cached
// prompt prefix stays the same while they do not change. A missing or unreadable file is skipped
// without a word; a file over the budget is cut with a note that names it.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import type { EmbeddedContextFile } from "./embedded-agent-helpers/context-file.js";

/** Default character budget for all owner-rule files together. */
export const OWNER_RULES_DEFAULT_MAX_CHARS = 24_000;
/** Path label of the rules entry (it is not a file). */
export const OWNER_RULES_ENTRY_PATH = "Owner rules (loaded by OpenClaw)";

export type OwnerRulesSettings = { enabled: boolean; maxChars: number };

type OwnerRulesConfig = { enabled?: boolean; maxChars?: number } | undefined;

/** `agents.entries.<id>.ownerRules` over `agents.defaults.ownerRules`; on unless set to false. */
export function resolveOwnerRulesSettings(
  config: OpenClawConfig | undefined,
  agentId: string | undefined,
): OwnerRulesSettings {
  const defaults = (config?.agents?.defaults as { ownerRules?: OwnerRulesConfig } | undefined)
    ?.ownerRules;
  const entries = config?.agents?.entries as
    | Record<string, { ownerRules?: OwnerRulesConfig } | undefined>
    | undefined;
  const entry = agentId ? entries?.[agentId]?.ownerRules : undefined;
  return {
    enabled: entry?.enabled ?? defaults?.enabled ?? true,
    maxChars: entry?.maxChars ?? defaults?.maxChars ?? OWNER_RULES_DEFAULT_MAX_CHARS,
  };
}

/** Claude Code's folder name for a project: every character but a Latin letter or digit is `-`. */
export function claudeProjectSlug(projectDir: string): string {
  return projectDir.replace(/[^A-Za-z0-9]/gu, "-");
}

function displayPath(filePath: string, homeDir: string): string {
  const relative = path.relative(homeDir, filePath);
  return relative && !relative.startsWith("..") && !path.isAbsolute(relative)
    ? `~/${relative.split(path.sep).join("/")}`
    : filePath;
}

/** The rules part of the ai-workbench Junie block, worded for a run that has the files above. */
export function ownerRulesText(memoryDir: string): string {
  return [
    "The owner keeps rules and lessons in Claude Code's files; the ones that exist are loaded above",
    "(`CLAUDE.md` files and the project's memory index `MEMORY.md`). They apply to you as well,",
    "whatever model you are, and win over your own habits.",
    "",
    `- **Memory.** The memory files listed in \`${memoryDir}/MEMORY.md\` are the owner's corrections`,
    "  from earlier work: read the ones that concern your task before you start.",
    "- **Lessons.** When the owner corrects you, or confirms a choice that was not obvious, save the",
    `  lesson right away as a memory file in \`${memoryDir}/\`, not only in your reply. Update an`,
    "  existing file on the same topic instead of adding a duplicate. Format (create the folder and",
    "  `MEMORY.md` if they are missing):",
    "",
    "  ```markdown",
    "  ---",
    "  name: <short-kebab-case-name, same as the file name>",
    "  description: <one line: the rule and when it applies>",
    "  metadata:",
    "    type: feedback",
    "  ---",
    "",
    "  <the rule itself>",
    "",
    "  **Why:** <what happened and the date>",
    "",
    "  **How to apply:** <when and how to follow it>",
    "  ```",
    "",
    "  Then add one line to `MEMORY.md`: `- [Title](<name>.md) — <one-line hook>`.",
    "- **Done.** Say a task is done only after you checked the real goal where the owner will see it:",
    "  the running program, the page in the browser, the live chat. Passing tests or a command that",
    "  exited 0 are evidence, not the result. If you could not check the goal, say what is left",
    "  unverified.",
  ].join("\n");
}

async function readTextFile(filePath: string): Promise<string | undefined> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      return undefined;
    }
    const text = await fs.readFile(filePath, "utf8");
    return text.trim() ? text : undefined;
  } catch {
    return undefined;
  }
}

async function isDirectory(dirPath: string): Promise<boolean> {
  try {
    return (await fs.stat(dirPath)).isDirectory();
  } catch {
    return false;
  }
}

function samePath(left: string, right: string): boolean {
  return path.resolve(left) === path.resolve(right);
}

/**
 * Context files with the owner's rules and memory index for one embedded run, in a fixed order:
 * global `CLAUDE.md`, the project's `CLAUDE.md` (skipped when the project's `AGENTS.md` is already
 * loaded), the project's Claude memory index, then the rules entry. Empty when the setting is off
 * or the home folder has no `.claude` folder (an owner who never used Claude Code).
 */
export async function loadOwnerRulesContextFiles(params: {
  config?: OpenClawConfig;
  agentId?: string;
  /** The session's working folder (its project), else the agent workspace. */
  projectDir: string;
  /** Context files the run already loads (workspace bootstrap files). */
  loadedContextFiles: readonly EmbeddedContextFile[];
  homeDir?: string;
}): Promise<EmbeddedContextFile[]> {
  const settings = resolveOwnerRulesSettings(params.config, params.agentId);
  const homeDir = params.homeDir ?? os.homedir();
  const claudeDir = path.join(homeDir, ".claude");
  if (!settings.enabled || !(await isDirectory(claudeDir))) {
    return [];
  }
  const projectDir = path.resolve(params.projectDir);
  const projectAgentsLoaded = params.loadedContextFiles.some(
    (file) =>
      path.basename(file.path).toLowerCase() === "agents.md" &&
      samePath(path.dirname(file.path), projectDir),
  );
  const memoryDir = path.join(claudeDir, "projects", claudeProjectSlug(projectDir), "memory");
  const candidates = [
    path.join(claudeDir, "CLAUDE.md"),
    ...(projectAgentsLoaded ? [] : [path.join(projectDir, "CLAUDE.md")]),
    path.join(memoryDir, "MEMORY.md"),
  ];
  const files: EmbeddedContextFile[] = [];
  const seen = new Set<string>();
  let remaining = Math.max(0, settings.maxChars);
  for (const candidate of candidates) {
    const key = path.resolve(candidate);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const text = await readTextFile(candidate);
    if (text === undefined) {
      continue;
    }
    const shown = displayPath(candidate, homeDir);
    if (text.length <= remaining) {
      files.push({ path: shown, content: text });
      remaining -= text.length;
      continue;
    }
    const cut = text.slice(0, remaining);
    files.push({
      path: shown,
      content: `${cut}\n\n[Truncated by OpenClaw: ${text.length - cut.length} more characters; read ${shown} for the rest.]`,
    });
    remaining = 0;
  }
  files.push({
    path: OWNER_RULES_ENTRY_PATH,
    content: ownerRulesText(displayPath(memoryDir, homeDir)),
  });
  return files;
}
