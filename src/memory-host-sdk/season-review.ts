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
  /** Cron cadence of the managed trigger (quarterly by default). */
  frequency: string;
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

/** Cron cadence (04:00 on the 1st of every third month) — the managed cron that fires the phase. */
export const DEFAULT_SEASON_REVIEW_FREQUENCY = "0 4 1 */3 *";

export const DEFAULT_SEASON_REVIEW_CONFIG: MemorySeasonReviewConfig = {
  enabled: true,
  frequency: DEFAULT_SEASON_REVIEW_FREQUENCY,
  minIntervalDays: 90,
  minNewNotes: 25,
  triggerMode: "and",
  autonomy: "ask",
  noteTypes: ["project", "reference", "feedback", "user"],
  archiveDir: "archive",
};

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
    frequency: patch.frequency ?? DEFAULT_SEASON_REVIEW_CONFIG.frequency,
    minIntervalDays: patch.minIntervalDays ?? DEFAULT_SEASON_REVIEW_CONFIG.minIntervalDays,
    minNewNotes: patch.minNewNotes ?? DEFAULT_SEASON_REVIEW_CONFIG.minNewNotes,
    triggerMode: patch.triggerMode ?? DEFAULT_SEASON_REVIEW_CONFIG.triggerMode,
    autonomy: patch.autonomy ?? DEFAULT_SEASON_REVIEW_CONFIG.autonomy,
    noteTypes: patch.noteTypes ? [...patch.noteTypes] : [...DEFAULT_SEASON_REVIEW_CONFIG.noteTypes],
    archiveDir: patch.archiveDir ?? DEFAULT_SEASON_REVIEW_CONFIG.archiveDir,
  };
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function asBool(v: unknown): boolean | undefined {
  if (typeof v === "boolean") return v;
  if (v === "true") return true;
  if (v === "false") return false;
  return undefined;
}

function asPositiveInt(v: unknown): number | undefined {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : Number.NaN;
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

function asNonEmptyStringArray(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v
    .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    .map((s) => s.trim());
  return out.length ? out : undefined;
}

/** Parses a raw plugin-config record (dreaming.seasonReview) into a typed config, merged over defaults. */
export function parseSeasonReviewConfig(raw: unknown): MemorySeasonReviewConfig {
  const r = asRecord(raw);
  if (!r) {
    return resolveSeasonReviewConfig(undefined);
  }
  const enabled = asBool(r.enabled);
  const minIntervalDays = asPositiveInt(r.minIntervalDays);
  const minNewNotes = asPositiveInt(r.minNewNotes);
  const triggerMode: SeasonReviewTriggerMode | undefined =
    r.triggerMode === "or" ? "or" : r.triggerMode === "and" ? "and" : undefined;
  const autonomy: SeasonReviewAutonomy | undefined =
    r.autonomy === "auto" ? "auto" : r.autonomy === "ask" ? "ask" : undefined;
  const noteTypes = asNonEmptyStringArray(r.noteTypes);
  const archiveDir =
    typeof r.archiveDir === "string" && r.archiveDir.trim() ? r.archiveDir.trim() : undefined;
  const frequency =
    typeof r.frequency === "string" && r.frequency.trim() ? r.frequency.trim() : undefined;
  return resolveSeasonReviewConfig({
    ...(enabled !== undefined ? { enabled } : {}),
    ...(frequency ? { frequency } : {}),
    ...(minIntervalDays !== undefined ? { minIntervalDays } : {}),
    ...(minNewNotes !== undefined ? { minNewNotes } : {}),
    ...(triggerMode ? { triggerMode } : {}),
    ...(autonomy ? { autonomy } : {}),
    ...(noteTypes ? { noteTypes } : {}),
    ...(archiveDir ? { archiveDir } : {}),
  });
}

/**
 * The kb-review protocol delivered to the agent as the season-review turn prompt. The season cron
 * carries a system-event text distinct from the dreaming sweep, so it is not intercepted by the
 * promotion handler and reaches the agent as an ordinary turn that restructures its own notes.
 */
export function buildSeasonReviewProtocol(config: MemorySeasonReviewConfig): string {
  const types = config.noteTypes.join(", ");
  const mode =
    config.autonomy === "auto"
      ? "Autonomy: perform the restructuring yourself and do not ask for confirmation."
      : "Autonomy: propose the restructuring plan and wait for the owner's confirmation before changing any file.";
  return [
    "Seasonal knowledge review of your own memory notes (kb-review protocol).",
    "",
    `1. Inventory every note under your memory directory. If fewer than ${config.minNewNotes} notes were added or changed since the last review (see the review journal), write a one-line journal entry "skipped: too few changes" and stop.`,
    "2. Merge duplicates: notes stating the same fact collapse into one; keep the clearest and remove the rest.",
    "3. Split over-general notes: a note holding more than one idea, or a title covering more than one topic, becomes several atomic notes — one idea each.",
    `4. Lay notes out by type and domain: group into subfolders by metadata type (${types}) and by domain; set each note's frontmatter 'reviewed' to today's date and 'owner-agent' to yourself.`,
    "5. Rebuild the MEMORY.md index so every note is listed once at its new location.",
    `6. Archive the stale: move outdated notes into '${config.archiveDir}/'. Never delete a note.`,
    "7. Reclaim your own notes from the shared memory into your directory; leave only genuinely shared notes behind.",
    "8. Write a journal entry under 'memory/review-journal/' recording what you merged, split, moved and archived, with today's date.",
    "",
    mode,
    "Touch only your own notes. Do not change other agents' notes.",
  ].join("\n");
}

/**
 * Applies owner-build env overrides over a resolved config. A fork preset (installer) sets these so
 * the owner's build runs autonomously while the public default stays "ask":
 *   OPENCLAW_SEASON_REVIEW_AUTONOMY = ask | auto
 *   OPENCLAW_SEASON_REVIEW_ENABLED  = true | false
 */
export function applySeasonReviewEnvOverrides(
  config: MemorySeasonReviewConfig,
  env: NodeJS.ProcessEnv,
): MemorySeasonReviewConfig {
  const autonomyRaw = env.OPENCLAW_SEASON_REVIEW_AUTONOMY?.trim();
  const autonomy: SeasonReviewAutonomy | undefined =
    autonomyRaw === "auto" ? "auto" : autonomyRaw === "ask" ? "ask" : undefined;
  const enabled = asBool(env.OPENCLAW_SEASON_REVIEW_ENABLED?.trim());
  if (autonomy === undefined && enabled === undefined) {
    return config;
  }
  return {
    ...config,
    ...(autonomy ? { autonomy } : {}),
    ...(enabled !== undefined ? { enabled } : {}),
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
