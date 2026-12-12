import { describe, expect, it } from "vitest";
import { resolveConfiguredAcpSpawnCwd } from "./acp-spawn-runtime.js";

const cfgWith = (o: unknown) => o as unknown as Parameters<typeof resolveConfiguredAcpSpawnCwd>[0];

// N29: the per-agent ACP cwd moved from the core agents.entries.<id>.acp.cwd into the acpx
// plugin's own config (plugins.entries.acpx.config.agents.<id>.cwd). The resolver reads the new
// path first and falls back to the legacy core path so un-migrated configs still work.
describe("resolveConfiguredAcpSpawnCwd (N29 plugin config)", () => {
  it("reads the per-agent cwd from the acpx plugin config", () => {
    const cfg = cfgWith({
      plugins: { entries: { acpx: { config: { agents: { coder: { cwd: "/srv/new" } } } } } },
    });
    expect(resolveConfiguredAcpSpawnCwd(cfg, "coder")).toBe("/srv/new");
  });

  it("falls back to the legacy core agents.entries.<id>.acp.cwd", () => {
    const cfg = cfgWith({ agents: { entries: { coder: { acp: { cwd: "/srv/old" } } } } });
    expect(resolveConfiguredAcpSpawnCwd(cfg, "coder")).toBe("/srv/old");
  });

  it("prefers the acpx plugin config over the legacy core path", () => {
    const cfg = cfgWith({
      plugins: { entries: { acpx: { config: { agents: { coder: { cwd: "/srv/new" } } } } } },
      agents: { entries: { coder: { acp: { cwd: "/srv/old" } } } },
    });
    expect(resolveConfiguredAcpSpawnCwd(cfg, "coder")).toBe("/srv/new");
  });

  it("returns undefined when neither is set or no agent id is given", () => {
    expect(resolveConfiguredAcpSpawnCwd(cfgWith({}), "coder")).toBeUndefined();
    expect(resolveConfiguredAcpSpawnCwd(cfgWith({}), undefined)).toBeUndefined();
  });
});
