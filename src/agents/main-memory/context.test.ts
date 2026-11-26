import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { claudeProjectSlug, resolveMainMemoryAdapter } from "./adapters.js";
import {
  MAIN_MEMORY_RULES_PATH,
  loadMainMemoryContextFiles,
  resolveMainMemorySettings,
} from "./context.js";

let root: string;
let home: string;
let project: string;
let workspace: string;

async function write(file: string, text: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "main-memory-"));
  home = path.join(root, "home");
  project = path.join(root, "src", "my_app");
  workspace = path.join(root, "workspace");
  await fs.mkdir(project, { recursive: true });
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const claudeMemoryDir = () =>
  path.join(home, ".claude", "projects", claudeProjectSlug(project), "memory");

function load(
  overrides: Partial<Parameters<typeof loadMainMemoryContextFiles>[0]> = {},
): ReturnType<typeof loadMainMemoryContextFiles> {
  return loadMainMemoryContextFiles({
    currentRuntime: "openclaw",
    mainRuntime: "claude-cli",
    projectDir: project,
    workspaceDir: workspace,
    loadedContextFiles: [],
    homeDir: home,
    ...overrides,
  });
}

describe("main model memory for other models (fork)", () => {
  it("names a project's Claude folder as Claude Code does", () => {
    expect(claudeProjectSlug("/home/me/src/my_app")).toBe("-home-me-src-my-app");
    expect(claudeProjectSlug("/home/me/Проект")).toBe("-home-me-------");
  });

  it("picks the adapter by the main runtime, OpenClaw's own for anything else", () => {
    expect(resolveMainMemoryAdapter("claude-cli").id).toBe("claude-cli");
    expect(resolveMainMemoryAdapter("codex-cli").id).toBe("codex");
    expect(resolveMainMemoryAdapter("some-new-cli").id).toBe("openclaw");
    expect(resolveMainMemoryAdapter(undefined).id).toBe("openclaw");
  });

  it("gives a model inside OpenClaw the Claude CLI main model's rules, memory index and lesson rules", async () => {
    await write(path.join(home, ".claude", "CLAUDE.md"), "Global rule: no attribution.");
    await write(path.join(project, "CLAUDE.md"), "Project rule.");
    await write(path.join(claudeMemoryDir(), "MEMORY.md"), "- [Lesson](lesson.md) — hook");
    const files = await load();
    expect(files.map((file) => file.path)).toEqual([
      "~/.claude/CLAUDE.md",
      path.join(project, "CLAUDE.md"),
      `~/.claude/projects/${claudeProjectSlug(project)}/memory/MEMORY.md`,
      MAIN_MEMORY_RULES_PATH,
    ]);
    const rules = files.at(-1)?.content ?? "";
    expect(rules).toContain("main model (Claude Code)");
    expect(rules).toContain(`${claudeMemoryDir()}/`);
    expect(rules).toContain("type: feedback");
    expect(rules).toContain("Say a task is done only after you checked the real goal");
  });

  it("gives nothing to the main runtime itself", async () => {
    await write(path.join(home, ".claude", "CLAUDE.md"), "Global rule.");
    expect(await load({ currentRuntime: "claude-cli" })).toEqual([]);
    expect(await load({ currentRuntime: "pi", mainRuntime: "openclaw" })).toEqual([]);
    // An unset runtime resolves to `auto`: the main model runs inside OpenClaw.
    for (const mainRuntime of ["auto", "default", " AUTO "]) {
      expect(await load({ currentRuntime: "openclaw", mainRuntime })).toEqual([]);
    }
  });

  it("treats an `auto` main runtime as OpenClaw for other runtimes", async () => {
    const files = await load({ currentRuntime: "claude-cli", mainRuntime: "auto" });
    expect(files.map((file) => file.path)).toEqual([MAIN_MEMORY_RULES_PATH]);
    expect(files[0]?.content).toContain("main model (OpenClaw)");
    expect(files[0]?.content).toContain(path.join(workspace, "MEMORY.md"));
  });

  it("follows a Codex main model: its AGENTS.md files and lessons in its global file", async () => {
    await write(path.join(home, ".codex", "AGENTS.md"), "Codex global rule.");
    await write(path.join(project, "AGENTS.md"), "Project agents.");
    const files = await load({ mainRuntime: "codex" });
    expect(files.map((file) => file.path)).toEqual([
      "~/.codex/AGENTS.md",
      path.join(project, "AGENTS.md"),
      MAIN_MEMORY_RULES_PATH,
    ]);
    expect(files.at(-1)?.content).toContain("## Owner lessons");
    // A project AGENTS.md the run already loads is not added twice.
    const again = await load({
      mainRuntime: "codex",
      loadedContextFiles: [{ path: path.join(project, "AGENTS.md"), content: "x" }],
    });
    expect(again.map((file) => file.path)).toEqual(["~/.codex/AGENTS.md", MAIN_MEMORY_RULES_PATH]);
  });

  it("gives a CLI that is not the main runtime the OpenClaw lesson rule when OpenClaw is main", async () => {
    const files = await load({ currentRuntime: "claude-cli", mainRuntime: "openclaw" });
    expect(files.map((file) => file.path)).toEqual([MAIN_MEMORY_RULES_PATH]);
    expect(files[0]?.content).toContain(path.join(workspace, "MEMORY.md"));
  });

  it("skips missing files silently, a project CLAUDE.md next to a loaded AGENTS.md, and a machine without the main runtime's folder", async () => {
    await write(path.join(project, "CLAUDE.md"), "Project rule.");
    expect(await load()).toEqual([]);
    await fs.mkdir(path.join(home, ".claude"), { recursive: true });
    const files = await load({
      loadedContextFiles: [{ path: path.join(project, "AGENTS.md"), content: "agents" }],
    });
    expect(files.map((file) => file.path)).toEqual([MAIN_MEMORY_RULES_PATH]);
  });

  it("is switched by agents.defaults/entries.mainMemory, whose runtime wins", async () => {
    await write(path.join(home, ".claude", "CLAUDE.md"), "Global rule.");
    const config = {
      agents: {
        defaults: { mainMemory: { enabled: true } },
        entries: {
          quiet: { mainMemory: { enabled: false } },
          pinned: { mainMemory: { runtime: "claude-cli" } },
        },
      },
    } as unknown as OpenClawConfig;
    expect(resolveMainMemorySettings(config, "quiet").enabled).toBe(false);
    expect(resolveMainMemorySettings(undefined, undefined)).toEqual({
      enabled: true,
      maxChars: 24_000,
    });
    expect(await load({ config, agentId: "quiet" })).toEqual([]);
    const pinned = await load({ config, agentId: "pinned", mainRuntime: "openclaw" });
    expect(pinned[0]?.path).toBe("~/.claude/CLAUDE.md");
  });

  it("cuts files over the budget with a note that names the file", async () => {
    await write(path.join(home, ".claude", "CLAUDE.md"), "a".repeat(30));
    await write(path.join(project, "CLAUDE.md"), "b".repeat(30));
    await write(path.join(claudeMemoryDir(), "MEMORY.md"), "c".repeat(10));
    const config = { agents: { defaults: { mainMemory: { maxChars: 40 } } } } as OpenClawConfig;
    const files = await load({ config });
    expect(files[0]?.content).toBe("a".repeat(30));
    expect(files[1]?.content).toBe(
      `${"b".repeat(10)}\n\n[Truncated by OpenClaw: 20 more characters; read ${path.join(project, "CLAUDE.md")} for the rest.]`,
    );
    expect(files[2]?.content).toContain("[Truncated by OpenClaw: 10 more characters;");
  });
});
