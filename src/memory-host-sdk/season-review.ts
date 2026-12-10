/**
 * Season review: the quarterly knowledge-restructure gate (N24).
 *
 * A coarse cadence atop the daily dreaming phases (light/deep/rem): each chat periodically
 * revisits its own memory — dedupe, split over-broad notes, lay out by type+domain, rebuild the
 * index, archive the stale. This module owns only the *trigger* decision; the phase wiring (cron,
 * event, protocol prompt) and the restructure protocol live with the dreaming phase machinery.
 *
 * Owner decisions (10.12.2026): taxonomy type+domain with a configurable type set; trigger
 * configurable by both quarter AND new-note count; stale → archive (never delete); autonomy
 * configurable, default "ask", the owner build sets "auto"; the phase rides the dreaming engine.
 */

/** Whether the review acts on its own or asks the owner to confirm first. */
export type SeasonReviewAutonomy = "ask" | "auto";

/** How the cadence and new-note factors combine into a run decision. */
export type SeasonReviewTriggerMode = "and" | "or";

export type MemorySeasonReviewConfig = {
  enabled: boolean;
  /** Minimum days since the last review before the cadence factor is satisfied. */
  minIntervalDays: number;
  /** Minimum notes added/changed since the last review before the volume factor is satisfied. */
  minNewNotes: number;
  /** "and" gates on both factors (default), "or" on either. */
  triggerMode: SeasonReviewTriggerMode;
  autonomy: SeasonReviewAutonomy;
  /** Configurable taxonomy type set; the owner may add project-specific types. */
  noteTypes: string[];
  /** Subfolder (under the agent memory dir) that retired notes move into. */
  archiveDir: string;
};

export const DEFAULT_SEASON_REVIEW_CONFIG: MemorySeasonReviewConfig = {
  enabled: true,
  minIntervalDays: 90,
  minNewNotes: 25,
  triggerMode: "and",
  autonomy: "ask",
  noteTypes: ["project", "reference", "feedback", "user"],
  archiveDir: "archive",
};

/** Cron cadence (04:00 on the 1st of every third month) — the managed cron that fires the phase. */
export const DEFAULT_SEASON_REVIEW_FREQUENCY = "0 4 1 */3 *";

type SeasonReviewConfigPatch = Partial<MemorySeasonReviewConfig>;

/** Merges an owner patch over the defaults, keeping unset fields at their default. */
export function resolveSeasonReviewConfig(
  patch: SeasonReviewConfigPatch | undefined,
): MemorySeasonReviewConfig {
  if (!patch) {
    return { ...DEFAULT_SEASON_REVIEW_CONFIG, noteTypes: [...DEFAULT_SEASON_REVIEW_CONFIG.noteTypes] };
  }
  return {
    enabled: patch.enabled ?? DEFAULT_SEASON_REVIEW_CONFIG.enabled,
    minIntervalDays: patch.minIntervalDays ?? DEFAULT_SEASON_REVIEW_CONFIG.minIntervalDays,
    minNewNotes: patch.minNewNotes ?? DEFAULT_SEASON_REVIEW_CONFIG.minNewNotes,
    triggerMode: patch.triggerMode ?? DEFAULT_SEASON_REVIEW_CONFIG.triggerMode,
    autonomy: patch.autonomy ?? DEFAULT_SEASON_REVIEW_CONFIG.autonomy,
    noteTypes: patch.noteTypes ? [...patch.noteTypes] : [...DEFAULT_SEASON_REVIEW_CONFIG.noteTypes],
    archiveDir: patch.archiveDir ?? DEFAULT_SEASON_REVIEW_CONFIG.archiveDir,
  };
}

export type SeasonReviewState = {
  /** Epoch ms of the last completed review; undefined means never reviewed. */
  lastReviewAt?: number;
  /** Notes added or changed since the last review. */
  newNoteCount: number;
};

export type SeasonReviewDecision = { run: boolean; reason: string };

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Decides whether a season review should run now. The managed cron sets the cadence; this gate is
 * re-checked when it fires (and is reusable for a manual trigger), combining the cadence and
 * new-note factors per the configured mode.
 */
export function shouldRunSeasonReview(
  state: SeasonReviewState,
  config: MemorySeasonReviewConfig,
  now: number,
): SeasonReviewDecision {
  if (!config.enabled) {
    return { run: false, reason: "season review disabled" };
  }
  const elapsedDays =
    state.lastReviewAt === undefined ? Number.POSITIVE_INFINITY : (now - state.lastReviewAt) / DAY_MS;
  const cadenceReady = elapsedDays >= config.minIntervalDays;
  const volumeReady = state.newNoteCount >= config.minNewNotes;

  const run = config.triggerMode === "or" ? cadenceReady || volumeReady : cadenceReady && volumeReady;
  if (run) {
    return { run: true, reason: `cadence=${cadenceReady} volume=${volumeReady} mode=${config.triggerMode}` };
  }
  if (!cadenceReady && !volumeReady) {
    return {
      run: false,
      reason: `within interval (${elapsedDays.toFixed(0)}/${config.minIntervalDays} days) and too few notes (${state.newNoteCount}/${config.minNewNotes})`,
    };
  }
  if (!cadenceReady) {
    return {
      run: false,
      reason: `within interval (${elapsedDays.toFixed(0)}/${config.minIntervalDays} days)`,
    };
  }
  return { run: false, reason: `too few notes (${state.newNoteCount}/${config.minNewNotes})` };
}
