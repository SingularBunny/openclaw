// Memory Core tests cover flush plan plugin behavior.
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildMemoryFlushPlan } from "./flush-plan.js";

function flushCfg(knowledgeArticle: unknown) {
  return {
    agents: { defaults: { compaction: { memoryFlush: { knowledgeArticle } } } },
  } as unknown as NonNullable<Parameters<typeof buildMemoryFlushPlan>[0]>["cfg"];
}

describe("buildMemoryFlushPlan", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("falls back when the injected timestamp is outside Date range", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 4, 30, 12, 0, 0));

    const plan = buildMemoryFlushPlan({
      nowMs: 8_640_000_000_000_001,
    });

    expect(plan?.relativePath).toBe("memory/2026-05-30.md");
  });

  it.each([
    [8_000, 2_000, 3_000],
    [32_768, 8_192, 4_000],
    [128_000, 20_000, 4_000],
  ])(
    "sizes its reserve and maintenance headroom to a %i-token context window",
    (contextWindowTokens, reserveTokensFloor, softThresholdTokens) => {
      expect(buildMemoryFlushPlan({ contextWindowTokens })).toMatchObject({
        reserveTokensFloor,
        softThresholdTokens,
      });
    },
  );

  const NOON_UTC = Date.UTC(2026, 11, 11, 12, 0, 0);

  it("adds a create-only knowledge-base inbox arm when a folder is set", () => {
    const plan = buildMemoryFlushPlan({ cfg: flushCfg({ dir: "/srv/kb" }), nowMs: NOON_UTC });
    // Articles go into the default "inbox" subfolder, never the base root.
    expect(plan?.auxCreateOnlyDir).toBe(path.join("/srv/kb", "inbox"));
    // The agent memory note stays the append-only target.
    expect(plan?.relativePath).toBe("memory/2026-12-11.md");
    // The prompt directs creating NEW self-contained knowledge-base articles only.
    expect(plan?.prompt).toMatch(/knowledge[- ]base/i);
    expect(plan?.prompt).toMatch(/new/i);
    expect(plan?.prompt).toMatch(/never (edit|overwrite|change)/i);
    expect(plan?.systemPrompt).toMatch(/knowledge[- ]base/i);
  });

  it("honors a custom inbox subfolder and expands ~/", () => {
    expect(
      buildMemoryFlushPlan({
        cfg: flushCfg({ dir: "/srv/kb", inboxSubdir: "compaction" }),
        nowMs: NOON_UTC,
      })?.auxCreateOnlyDir,
    ).toBe(path.join("/srv/kb", "compaction"));
    expect(
      buildMemoryFlushPlan({ cfg: flushCfg({ dir: "~/kb" }), nowMs: NOON_UTC })?.auxCreateOnlyDir,
    ).toBe(path.join(os.homedir(), "kb", "inbox"));
  });

  it("omits the knowledge-article arm when unset or disabled", () => {
    expect(buildMemoryFlushPlan({ nowMs: NOON_UTC })?.auxCreateOnlyDir).toBeUndefined();
    const disabled = buildMemoryFlushPlan({
      cfg: flushCfg({ enabled: false, dir: "/srv/kb" }),
      nowMs: NOON_UTC,
    });
    expect(disabled?.auxCreateOnlyDir).toBeUndefined();
    expect(disabled?.prompt).not.toMatch(/knowledge base/i);
  });

  it("reads the knowledge-article config injected from the plugin's own config (N29)", () => {
    // The plugin resolves knowledgeArticle from plugins.entries.<id>.config and injects it;
    // this path works without any legacy agents.defaults.compaction.memoryFlush core config.
    const plan = buildMemoryFlushPlan({ knowledgeArticle: { dir: "/srv/kb" }, nowMs: NOON_UTC });
    expect(plan?.auxCreateOnlyDir).toBe(path.join("/srv/kb", "inbox"));
  });

  it("prefers the injected plugin config over the legacy core path (N29)", () => {
    const plan = buildMemoryFlushPlan({
      knowledgeArticle: { dir: "/new/kb" },
      cfg: flushCfg({ dir: "/old/kb" }),
      nowMs: NOON_UTC,
    });
    expect(plan?.auxCreateOnlyDir).toBe(path.join("/new/kb", "inbox"));
  });
});
