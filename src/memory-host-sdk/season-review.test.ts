/** Season (quarterly) knowledge-review trigger gate: cadence + new-note count, configurable. */
import { describe, expect, it } from "vitest";
import { resolveMemoryDreamingConfig } from "./dreaming.js";
import {
  applySeasonReviewEnvOverrides,
  buildSeasonReviewProtocol,
  DEFAULT_SEASON_REVIEW_CONFIG,
  parseSeasonReviewConfig,
  resolveSeasonReviewConfig,
  shouldRunSeasonReview,
} from "./season-review.js";

const DAY = 24 * 60 * 60 * 1000;
const now = Date.UTC(2026, 11, 10);

describe("resolveSeasonReviewConfig", () => {
  it("defaults: enabled, quarterly interval, ask autonomy, both-factor trigger, configurable types", () => {
    const c = resolveSeasonReviewConfig(undefined);
    expect(c.enabled).toBe(true);
    expect(c.frequency).toBe("0 4 1 */3 *");
    expect(c.minIntervalDays).toBe(90);
    expect(c.minNewNotes).toBe(25);
    expect(c.triggerMode).toBe("and");
    expect(c.autonomy).toBe("ask");
    expect(c.noteTypes).toEqual(["project", "reference", "feedback", "user"]);
    expect(c.archiveDir).toBe("archive");
  });

  it("owner overrides merge over defaults (e.g. autonomous build, extra type)", () => {
    const c = resolveSeasonReviewConfig({
      autonomy: "auto",
      noteTypes: ["project", "reference", "feedback", "user", "incident"],
      minNewNotes: 40,
    });
    expect(c.autonomy).toBe("auto");
    expect(c.minNewNotes).toBe(40);
    expect(c.noteTypes).toContain("incident");
    expect(c.minIntervalDays).toBe(90); // untouched default
  });
});

describe("parseSeasonReviewConfig (raw plugin config → typed)", () => {
  it("absent or non-object → defaults", () => {
    expect(parseSeasonReviewConfig(undefined)).toEqual(DEFAULT_SEASON_REVIEW_CONFIG);
    expect(parseSeasonReviewConfig("nope")).toEqual(DEFAULT_SEASON_REVIEW_CONFIG);
  });

  it("coerces and merges valid fields over defaults", () => {
    const c = parseSeasonReviewConfig({
      enabled: false,
      minIntervalDays: 30,
      minNewNotes: "40",
      triggerMode: "or",
      autonomy: "auto",
      noteTypes: ["project", "incident", "  ", 7],
      archiveDir: " retired ",
      frequency: "0 5 1 */3 *",
    });
    expect(c.enabled).toBe(false);
    expect(c.frequency).toBe("0 5 1 */3 *");
    expect(c.minIntervalDays).toBe(30);
    expect(c.minNewNotes).toBe(40); // numeric string coerced
    expect(c.triggerMode).toBe("or");
    expect(c.autonomy).toBe("auto");
    expect(c.noteTypes).toEqual(["project", "incident"]); // blanks and non-strings dropped
    expect(c.archiveDir).toBe("retired"); // trimmed
  });

  it("ignores invalid values, falling back to defaults", () => {
    const c = parseSeasonReviewConfig({
      minNewNotes: -5,
      minIntervalDays: "abc",
      triggerMode: "maybe",
      autonomy: "sometimes",
      noteTypes: [],
    });
    expect(c.minNewNotes).toBe(DEFAULT_SEASON_REVIEW_CONFIG.minNewNotes);
    expect(c.minIntervalDays).toBe(DEFAULT_SEASON_REVIEW_CONFIG.minIntervalDays);
    expect(c.triggerMode).toBe(DEFAULT_SEASON_REVIEW_CONFIG.triggerMode);
    expect(c.autonomy).toBe(DEFAULT_SEASON_REVIEW_CONFIG.autonomy);
    expect(c.noteTypes).toEqual(DEFAULT_SEASON_REVIEW_CONFIG.noteTypes);
  });
});

describe("resolveMemoryDreamingConfig wires seasonReview", () => {
  it("defaults seasonReview when dreaming config omits it", () => {
    const d = resolveMemoryDreamingConfig({ pluginConfig: {} });
    expect(d.seasonReview).toEqual(DEFAULT_SEASON_REVIEW_CONFIG);
  });

  it("reads dreaming.seasonReview overrides (e.g. owner build autonomous)", () => {
    const d = resolveMemoryDreamingConfig({
      pluginConfig: { dreaming: { seasonReview: { autonomy: "auto", minNewNotes: 10 } } },
    });
    expect(d.seasonReview.autonomy).toBe("auto");
    expect(d.seasonReview.minNewNotes).toBe(10);
    expect(d.seasonReview.triggerMode).toBe("and"); // untouched default
  });
});

describe("applySeasonReviewEnvOverrides (owner-build preset)", () => {
  it("no relevant env → config unchanged", () => {
    expect(applySeasonReviewEnvOverrides(DEFAULT_SEASON_REVIEW_CONFIG, {})).toEqual(
      DEFAULT_SEASON_REVIEW_CONFIG,
    );
  });

  it("OPENCLAW_SEASON_REVIEW_AUTONOMY=auto makes the owner build autonomous", () => {
    const c = applySeasonReviewEnvOverrides(DEFAULT_SEASON_REVIEW_CONFIG, {
      OPENCLAW_SEASON_REVIEW_AUTONOMY: "auto",
    });
    expect(c.autonomy).toBe("auto");
    expect(c.minNewNotes).toBe(DEFAULT_SEASON_REVIEW_CONFIG.minNewNotes); // others untouched
  });

  it("OPENCLAW_SEASON_REVIEW_ENABLED=false disables; invalid autonomy ignored", () => {
    const c = applySeasonReviewEnvOverrides(DEFAULT_SEASON_REVIEW_CONFIG, {
      OPENCLAW_SEASON_REVIEW_ENABLED: "false",
      OPENCLAW_SEASON_REVIEW_AUTONOMY: "bogus",
    });
    expect(c.enabled).toBe(false);
    expect(c.autonomy).toBe("ask"); // invalid ignored → default
  });
});

describe("buildSeasonReviewProtocol", () => {
  it("encodes the decided invariants: type+domain, archive-not-delete, journal, N gate, autonomy", () => {
    const p = buildSeasonReviewProtocol(DEFAULT_SEASON_REVIEW_CONFIG);
    expect(p).toMatch(/type and domain/i);
    expect(p).toContain("project, reference, feedback, user"); // configured types
    expect(p).toMatch(/Never delete a note/i); // archive, never delete
    expect(p).toMatch(/review-journal/);
    expect(p).toContain(String(DEFAULT_SEASON_REVIEW_CONFIG.minNewNotes)); // N gate
    expect(p).toMatch(/wait for the owner's confirmation/i); // default autonomy = ask
  });

  it("switches to autonomous wording when autonomy=auto and reflects custom types", () => {
    const p = buildSeasonReviewProtocol(
      resolveSeasonReviewConfig({ autonomy: "auto", noteTypes: ["project", "incident"] }),
    );
    expect(p).toMatch(/do not ask for confirmation/i);
    expect(p).toContain("project, incident");
  });
});

describe("shouldRunSeasonReview", () => {
  const cfg = DEFAULT_SEASON_REVIEW_CONFIG; // and: quarter AND >=25 notes

  it("never reviewed + enough notes → runs", () => {
    const r = shouldRunSeasonReview({ lastReviewAt: undefined, newNoteCount: 30 }, cfg, now);
    expect(r.run).toBe(true);
  });

  it("and-mode: a quarter passed but too few notes → does not run", () => {
    const r = shouldRunSeasonReview(
      { lastReviewAt: now - 120 * DAY, newNoteCount: 5 },
      cfg,
      now,
    );
    expect(r.run).toBe(false);
    expect(r.reason).toMatch(/note/i);
  });

  it("and-mode: enough notes but within the quarter → does not run", () => {
    const r = shouldRunSeasonReview(
      { lastReviewAt: now - 30 * DAY, newNoteCount: 100 },
      cfg,
      now,
    );
    expect(r.run).toBe(false);
    expect(r.reason).toMatch(/interval|quarter|day/i);
  });

  it("and-mode: quarter passed AND enough notes → runs", () => {
    const r = shouldRunSeasonReview(
      { lastReviewAt: now - 100 * DAY, newNoteCount: 30 },
      cfg,
      now,
    );
    expect(r.run).toBe(true);
  });

  it("or-mode: either factor alone triggers", () => {
    const or = resolveSeasonReviewConfig({ triggerMode: "or" });
    expect(
      shouldRunSeasonReview({ lastReviewAt: now - 100 * DAY, newNoteCount: 1 }, or, now).run,
    ).toBe(true);
    expect(
      shouldRunSeasonReview({ lastReviewAt: now - 1 * DAY, newNoteCount: 999 }, or, now).run,
    ).toBe(true);
    expect(
      shouldRunSeasonReview({ lastReviewAt: now - 1 * DAY, newNoteCount: 1 }, or, now).run,
    ).toBe(false);
  });

  it("disabled config never runs", () => {
    const off = resolveSeasonReviewConfig({ enabled: false });
    expect(
      shouldRunSeasonReview({ lastReviewAt: undefined, newNoteCount: 999 }, off, now).run,
    ).toBe(false);
  });
});
