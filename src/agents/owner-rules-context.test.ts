import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import {
  OWNER_RULES_ENTRY_PATH,
  claudeProjectSlug,
  loadOwnerRulesContextFiles,
  resolveOwnerRulesSettings,
} from "./owner-rules-context.js";

let root: string;
let home: string;
let project: string;

async function write(file: string, text: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "owner-rules-"));
  home = path.join(root, "home");
  project = path.join(root, "src", "my_app");
  await fs.mkdir(project, { recursive: true });
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const memoryDir = () =>
  path.join(home, ".claude", "projects", claudeProjectSlug(project), "memory");

describe("owner rules context (fork)", () => {
  it("names a project's Claude folder as Claude Code does", () => {
    expect(claudeProjectSlug("/home/me/src/my_app")).toBe("-home-me-src-my-app");
    expect(claudeProjectSlug("/home/me/Проект")).toBe("-home-me-------");
  });

  it("loads global and project CLAUDE.md and the memory index, then the rules", async () => {
    await write(path.join(home, ".claude", "CLAUDE.md"), "Global rule: no attribution.");
    await write(path.join(project, "CLAUDE.md"), "Project rule.");
    await write(path.join(memoryDir(), "MEMORY.md"), "- [Lesson](lesson.md) — hook");
    const files = await loadOwnerRulesContextFiles({
      projectDir: project,
      loadedContextFiles: [],
      homeDir: home,
    });
    expect(files.map((file) => file.path)).toEqual([
      "~/.claude/CLAUDE.md",
      path.join(project, "CLAUDE.md"),
      `~/.claude/projects/${claudeProjectSlug(project)}/memory/MEMORY.md`,
      OWNER_RULES_ENTRY_PATH,
    ]);
    expect(files[0]?.content).toBe("Global rule: no attribution.");
    const rules = files.at(-1)?.content ?? "";
    expect(rules).toContain(`~/.claude/projects/${claudeProjectSlug(project)}/memory/`);
    expect(rules).toContain("type: feedback");
    expect(rules).toContain("Say a task is done only after you checked the real goal");
  });

  it("skips missing files silently and the project's CLAUDE.md when its AGENTS.md is loaded", async () => {
    await write(path.join(project, "CLAUDE.md"), "Project rule.");
    await fs.mkdir(path.join(home, ".claude"), { recursive: true });
    const files = await loadOwnerRulesContextFiles({
      projectDir: project,
      loadedContextFiles: [{ path: path.join(project, "AGENTS.md"), content: "agents" }],
      homeDir: home,
    });
    expect(files.map((file) => file.path)).toEqual([OWNER_RULES_ENTRY_PATH]);
  });

  it("adds nothing without a ~/.claude folder or when switched off", async () => {
    await write(path.join(project, "CLAUDE.md"), "Project rule.");
    expect(
      await loadOwnerRulesContextFiles({
        projectDir: project,
        loadedContextFiles: [],
        homeDir: home,
      }),
    ).toEqual([]);
    await write(path.join(home, ".claude", "CLAUDE.md"), "Global rule.");
    const config = {
      agents: {
        defaults: { ownerRules: { enabled: true } },
        entries: { quiet: { ownerRules: { enabled: false } } },
      },
    } as unknown as OpenClawConfig;
    expect(resolveOwnerRulesSettings(config, "quiet").enabled).toBe(false);
    expect(resolveOwnerRulesSettings(config, "main").enabled).toBe(true);
    expect(resolveOwnerRulesSettings(undefined, undefined)).toEqual({
      enabled: true,
      maxChars: 24_000,
    });
    expect(
      await loadOwnerRulesContextFiles({
        config,
        agentId: "quiet",
        projectDir: project,
        loadedContextFiles: [],
        homeDir: home,
      }),
    ).toEqual([]);
  });

  it("cuts files over the budget with a note that names the file", async () => {
    await write(path.join(home, ".claude", "CLAUDE.md"), "a".repeat(30));
    await write(path.join(project, "CLAUDE.md"), "b".repeat(30));
    await write(path.join(memoryDir(), "MEMORY.md"), "c".repeat(10));
    const config = { agents: { defaults: { ownerRules: { maxChars: 40 } } } } as OpenClawConfig;
    const files = await loadOwnerRulesContextFiles({
      config,
      projectDir: project,
      loadedContextFiles: [],
      homeDir: home,
    });
    expect(files[0]?.content).toBe("a".repeat(30));
    expect(files[1]?.content).toBe(
      `${"b".repeat(10)}\n\n[Truncated by OpenClaw: 20 more characters; read ${path.join(project, "CLAUDE.md")} for the rest.]`,
    );
    expect(files[2]?.content).toContain("[Truncated by OpenClaw: 10 more characters;");
    expect(files.at(-1)?.path).toBe(OWNER_RULES_ENTRY_PATH);
  });
});
