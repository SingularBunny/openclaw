// Fork: where the agent's main model keeps the owner's rules and memory, per runtime. A model or
// agent that is not the main one gets these files in its prompt and is told to save lessons in
// the main model's format, so the main model sees them next time. One adapter per runtime; an
// unknown runtime falls back to OpenClaw's own workspace memory. Adding a runtime is one entry.
import fs from "node:fs";
import path from "node:path";

export type MainMemoryAdapterContext = {
  homeDir: string;
  /** The session's working folder (its project), else the agent workspace. */
  projectDir: string;
  /** The agent workspace (OpenClaw's own bootstrap files and memory). */
  workspaceDir: string;
  /** Context files the run already loads; a project rules file among them is not added twice. */
  loadedPaths: readonly string[];
};

export type MainMemorySources = {
  /** Files to load, in order; missing ones are skipped. */
  files: string[];
  /** The rules for saving a lesson where the main model reads it (paths written out). */
  lessons: string;
};

export type MainMemoryAdapter = {
  id: string;
  /** Runtime ids (normalized, lowercase) this adapter answers for. */
  runtimes: readonly string[];
  /** Human name of the main model's runtime, for the rules text. */
  label: string;
  sources(ctx: MainMemoryAdapterContext): MainMemorySources | undefined;
};

function isDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function loaded(ctx: MainMemoryAdapterContext, file: string): boolean {
  const wanted = path.resolve(file).toLowerCase();
  return ctx.loadedPaths.some((entry) => path.resolve(entry).toLowerCase() === wanted);
}

/** Claude Code's folder name for a project: every character but a Latin letter or digit is `-`. */
export function claudeProjectSlug(projectDir: string): string {
  return projectDir.replace(/[^A-Za-z0-9]/gu, "-");
}

const FEEDBACK_FILE_FORMAT = [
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
];

/** Claude CLI (Claude Code): global and project CLAUDE.md, per-project memory index and files. */
export const claudeCliMainMemory: MainMemoryAdapter = {
  id: "claude-cli",
  runtimes: ["claude-cli"],
  label: "Claude Code",
  sources(ctx) {
    const claudeDir = path.join(ctx.homeDir, ".claude");
    if (!isDirectory(claudeDir)) {
      return undefined;
    }
    const memoryDir = path.join(claudeDir, "projects", claudeProjectSlug(ctx.projectDir), "memory");
    const projectAgents = path.join(ctx.projectDir, "AGENTS.md");
    return {
      files: [
        path.join(claudeDir, "CLAUDE.md"),
        ...(loaded(ctx, projectAgents) ? [] : [path.join(ctx.projectDir, "CLAUDE.md")]),
        path.join(memoryDir, "MEMORY.md"),
      ],
      lessons: [
        `- **Memory.** The files listed in \`${path.join(memoryDir, "MEMORY.md")}\` are the owner's`,
        "  corrections from earlier work: read the ones that concern your task before you start.",
        "- **Lessons.** When the owner corrects you, or confirms a choice that was not obvious, save",
        `  the lesson right away as a memory file in \`${memoryDir}/\`, not only in your reply. Update`,
        "  an existing file on the same topic instead of adding a duplicate. Format (create the folder",
        "  and `MEMORY.md` if they are missing):",
        "",
        ...FEEDBACK_FILE_FORMAT,
        "",
        "  Then add one line to `MEMORY.md`: `- [Title](<name>.md) — <one-line hook>`.",
      ].join("\n"),
    };
  },
};

/** Codex: global and project AGENTS.md; lessons go into the global file. */
export const codexMainMemory: MainMemoryAdapter = {
  id: "codex",
  runtimes: ["codex", "codex-cli"],
  label: "Codex",
  sources(ctx) {
    const codexDir = path.join(ctx.homeDir, ".codex");
    if (!isDirectory(codexDir)) {
      return undefined;
    }
    const globalRules = path.join(codexDir, "AGENTS.md");
    const projectAgents = path.join(ctx.projectDir, "AGENTS.md");
    return {
      files: [globalRules, ...(loaded(ctx, projectAgents) ? [] : [projectAgents])],
      lessons: [
        "- **Lessons.** When the owner corrects you, or confirms a choice that was not obvious, save",
        `  the lesson right away in \`${globalRules}\` under a \`## Owner lessons\` heading (add it if`,
        "  missing): one bullet with the rule, why (what happened, the date) and when it applies.",
        "  Update an existing bullet on the same topic instead of adding a duplicate.",
      ].join("\n"),
    };
  },
};

/**
 * OpenClaw's own runtime: the workspace bootstrap files and memory. Runs inside OpenClaw load
 * them already, so only the lessons rule is added (for a CLI or other runtime that is not the main).
 */
export const openClawMainMemory: MainMemoryAdapter = {
  id: "openclaw",
  runtimes: ["openclaw", "auto", "pi"],
  label: "OpenClaw",
  sources(ctx) {
    const memoryDir = path.join(ctx.workspaceDir, "memory");
    return {
      files: [],
      lessons: [
        "- **Lessons.** When the owner corrects you, or confirms a choice that was not obvious, save",
        `  the lesson right away as a file in \`${memoryDir}/\` (a short Markdown note: the rule, why,`,
        `  when it applies) and add one line for it to \`${path.join(ctx.workspaceDir, "MEMORY.md")}\`.`,
      ].join("\n"),
    };
  },
};

export const MAIN_MEMORY_ADAPTERS: readonly MainMemoryAdapter[] = [
  claudeCliMainMemory,
  codexMainMemory,
  openClawMainMemory,
];

/** The adapter of a runtime id; OpenClaw's own memory for anything unknown. */
export function resolveMainMemoryAdapter(
  runtime: string | undefined,
  adapters: readonly MainMemoryAdapter[] = MAIN_MEMORY_ADAPTERS,
): MainMemoryAdapter {
  const id = runtime?.trim().toLowerCase();
  return (id && adapters.find((adapter) => adapter.runtimes.includes(id))) || openClawMainMemory;
}
