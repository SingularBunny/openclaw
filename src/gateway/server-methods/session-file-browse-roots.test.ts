import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  findSessionFileInBrowseRoots,
  resolveSessionBrowseRoots,
  selectSessionBrowseRoot,
} from "./session-file-browse-roots.js";

describe("resolveSessionBrowseRoots", () => {
  it("returns absolute folders outside the workspace, once each", () => {
    expect(
      resolveSessionBrowseRoots({
        root: "/data/projects/vps",
        runCwd: "/home/u/claude-desktop/VPS/",
        spawnedCwd: "/home/u/claude-desktop/VPS",
      }),
    ).toEqual(["/home/u/claude-desktop/VPS"]);
  });

  it("skips folders inside the workspace, relative paths and a missing workspace", () => {
    expect(
      resolveSessionBrowseRoots({
        root: "/data/projects/vps",
        runCwd: "/data/projects/vps/src",
        spawnedCwd: "relative/dir",
      }),
    ).toEqual([]);
    expect(resolveSessionBrowseRoots({ root: "/w", runCwd: "/w" })).toEqual([]);
    expect(resolveSessionBrowseRoots({ root: "/w", runCwd: "/w..x" })).toEqual(["/w..x"]);
    expect(resolveSessionBrowseRoots({ root: undefined, runCwd: "/x" })).toEqual([]);
  });

  // Fork: folders the owner declares for an agent (agents.entries.<id>.fileRoots), where a skill
  // works outside the chat's workspace and cwds.
  it("includes configured extra roots outside the workspace, filtered and deduped", () => {
    expect(
      resolveSessionBrowseRoots({
        root: "/w",
        runCwd: "/w",
        spawnedCwd: "/w",
        extraRoots: ["/home/u/.config/skill-area", "/w/inside", "rel/dir", "/home/u/.config/skill-area"],
      }),
    ).toEqual(["/home/u/.config/skill-area"]);
  });

  it("orders the run and spawned cwds before configured extra roots", () => {
    expect(
      resolveSessionBrowseRoots({
        root: "/w",
        runCwd: "/run",
        spawnedCwd: "/w",
        extraRoots: ["/extra"],
      }),
    ).toEqual(["/run", "/extra"]);
  });
});

describe("selectSessionBrowseRoot", () => {
  const base = { root: "/w", browseRoots: ["/cwd"] };
  it("keeps the workspace without a request and checks the folder and authority otherwise", async () => {
    const authorize = vi.fn(async () => true);
    expect(await selectSessionBrowseRoot({ ...base, requested: undefined, authorize })).toEqual({
      kind: "ok",
    });
    expect(await selectSessionBrowseRoot({ ...base, requested: "/w", authorize })).toEqual({
      kind: "ok",
    });
    expect(authorize).not.toHaveBeenCalled();
    expect(await selectSessionBrowseRoot({ ...base, requested: "/etc", authorize })).toMatchObject({
      kind: "session_root_unavailable",
    });
    expect(await selectSessionBrowseRoot({ ...base, requested: " /cwd ", authorize })).toEqual({
      kind: "ok",
      root: "/cwd",
    });
    expect(
      await selectSessionBrowseRoot({ ...base, requested: "/cwd", authorize: async () => false }),
    ).toEqual({ kind: "denied" });
  });
});

// Fork (F108): the bound ACP agent's cwd is a browse root, searched first for relative links.
describe("findSessionFileInBrowseRoots", () => {
  const dirs: string[] = [];
  const makeRoot = (file?: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "browse-root-"));
    dirs.push(dir);
    if (file) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), "x");
    }
    return dir;
  };
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("puts the ACP cwd first among the browse roots", () => {
    expect(
      resolveSessionBrowseRoots({ root: "/w", acpCwd: "/acp", runCwd: "/run", spawnedCwd: "/w" }),
    ).toEqual(["/acp", "/run"]);
  });

  it("keeps the agent's configured ACP folder after the chat is unbound", () => {
    expect(
      resolveSessionBrowseRoots({
        root: "/w",
        acpCwd: undefined,
        acpSpawnCwd: "/code",
        runCwd: "/run",
        spawnedCwd: "/run",
      }),
    ).toEqual(["/code", "/run"]);
    expect(
      resolveSessionBrowseRoots({ root: "/w", acpCwd: "/code", acpSpawnCwd: "/code", runCwd: "/run" }),
    ).toEqual(["/code", "/run"]);
  });

  it("returns the first root that has the file", async () => {
    const acp = makeRoot("docs/a.md");
    const run = makeRoot("docs/a.md");
    const authorize = vi.fn(async () => true);
    await expect(
      findSessionFileInBrowseRoots({ path: "docs/a.md", browseRoots: [acp, run], authorize }),
    ).resolves.toEqual({ root: acp, path: path.join(acp, "docs/a.md") });
    await expect(
      findSessionFileInBrowseRoots({ path: "docs/b.md", browseRoots: [acp, run], authorize }),
    ).resolves.toBeUndefined();
  });

  it("needs host-read authority and leaves absolute and home paths alone", async () => {
    const acp = makeRoot("docs/a.md");
    const denied = vi.fn(async () => false);
    await expect(
      findSessionFileInBrowseRoots({ path: "docs/a.md", browseRoots: [acp], authorize: denied }),
    ).resolves.toBeUndefined();
    const authorize = vi.fn(async () => true);
    for (const requested of [path.join(acp, "docs/a.md"), "~/docs/a.md", "C:/docs/a.md"]) {
      await expect(
        findSessionFileInBrowseRoots({ path: requested, browseRoots: [acp], authorize }),
      ).resolves.toBeUndefined();
    }
    expect(authorize).not.toHaveBeenCalled();
  });
});
