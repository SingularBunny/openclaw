import os from "node:os";
import path from "node:path";
import {
  DEFAULT_AGENT_COMPACTION_RESERVE_TOKENS_FLOOR,
  parseNonNegativeByteSize,
  resolveCronStyleNow,
  resolveEffectiveCompactionReserveTokens,
  SILENT_REPLY_TOKEN,
  type MemoryFlushPlan,
  type OpenClawConfig,
} from "openclaw/plugin-sdk/memory-core-host-runtime-core";
import { formatMemoryDreamingDay } from "openclaw/plugin-sdk/memory-core-host-status";
import { resolveMemoryCoreNowMs } from "./time.js";

const DEFAULT_MEMORY_FLUSH_SOFT_TOKENS = 4000;
const DEFAULT_MEMORY_FLUSH_FORCE_TRANSCRIPT_BYTES = 2 * 1024 * 1024;

const MEMORY_FLUSH_TARGET_HINT =
  "Store durable memories only in memory/YYYY-MM-DD.md (create memory/ if needed).";
const MEMORY_FLUSH_APPEND_ONLY_HINT =
  "If memory/YYYY-MM-DD.md already exists, APPEND new content only and do not overwrite existing entries.";
const MEMORY_FLUSH_READ_ONLY_HINT =
  "Treat workspace bootstrap/reference files such as MEMORY.md, DREAMS.md, SOUL.md, and AGENTS.md as read-only during this flush; never overwrite, replace, or edit them.";
const DEFAULT_MEMORY_FLUSH_PROMPT = [
  "Pre-compaction memory flush.",
  MEMORY_FLUSH_TARGET_HINT,
  MEMORY_FLUSH_READ_ONLY_HINT,
  MEMORY_FLUSH_APPEND_ONLY_HINT,
  "Do NOT create timestamped variant files (e.g., YYYY-MM-DD-HHMM.md); always use the standard YYYY-MM-DD.md filename.",
  `If nothing to store, reply with ${SILENT_REPLY_TOKEN}.`,
].join(" ");

const DEFAULT_MEMORY_FLUSH_SYSTEM_PROMPT = [
  "Pre-compaction memory flush turn.",
  "The session is near auto-compaction; capture durable memories to disk.",
  MEMORY_FLUSH_TARGET_HINT,
  MEMORY_FLUSH_READ_ONLY_HINT,
  MEMORY_FLUSH_APPEND_ONLY_HINT,
  `You may reply, but usually ${SILENT_REPLY_TOKEN} is correct.`,
].join(" ");

function normalizeNonNegativeInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  const int = Math.floor(value);
  return int >= 0 ? int : null;
}

/** Expand a leading `~/` against the home directory; leave other paths unchanged. */
function expandHome(dir: string): string {
  if (dir === "~") {
    return os.homedir();
  }
  if (dir.startsWith("~/")) {
    return path.join(os.homedir(), dir.slice(2));
  }
  return dir;
}

const DEFAULT_KNOWLEDGE_ARTICLE_INBOX = "inbox";

/** Resolve the optional create-only knowledge-base inbox folder from the memory-flush config. */
type KnowledgeArticleConfig = { enabled?: boolean; dir?: string; inboxSubdir?: string };
function resolveKnowledgeArticleDir(ka: KnowledgeArticleConfig | undefined): string | undefined {
  if (!ka || ka.enabled === false) {
    return undefined;
  }
  const dir = typeof ka.dir === "string" ? ka.dir.trim() : "";
  if (!dir) {
    return undefined;
  }
  const inboxSubdir =
    typeof ka.inboxSubdir === "string" && ka.inboxSubdir.trim()
      ? ka.inboxSubdir.trim()
      : DEFAULT_KNOWLEDGE_ARTICLE_INBOX;
  return path.join(expandHome(dir), inboxSubdir);
}

function knowledgeArticlePromptLine(dir: string): string {
  return [
    `Also capture durable factual experience, outcomes, and decisions as new, self-contained`,
    `knowledge-base articles under ${dir} — one article per topic, each understandable on its own`,
    "without this chat. Explicitly include RESEARCH: every external source you consulted",
    "(articles, studies, standards, documentation, web pages) with its working source URL, and",
    "your own investigations or analyses and what they found — keep the link so each finding stays",
    "verifiable; a research finding saved without its source is not worth keeping. Only CREATE new",
    "files there; never edit, overwrite, or change an existing file, and write nothing outside that",
    "folder. Keep behavioral rules, preferences, and corrections in the memory note, not here.",
  ].join(" ");
}

export function buildMemoryFlushPlan(
  params: {
    cfg?: OpenClawConfig;
    nowMs?: number;
    contextWindowTokens?: number;
    /** Fork (N29): knowledge-article config resolved by the plugin from its own config
     * (plugins.entries.<id>.config.knowledgeArticle); falls back to the legacy core path. */
    knowledgeArticle?: KnowledgeArticleConfig;
  } = {},
): MemoryFlushPlan | null {
  const nowMs = resolveMemoryCoreNowMs(params.nowMs);
  const cfg = params.cfg;
  const defaults = cfg?.agents?.defaults?.compaction?.memoryFlush;
  if (defaults?.enabled === false) {
    return null;
  }

  let softThresholdTokens =
    normalizeNonNegativeInt(defaults?.softThresholdTokens) ?? DEFAULT_MEMORY_FLUSH_SOFT_TOKENS;
  const forceFlushTranscriptBytes =
    parseNonNegativeByteSize(defaults?.forceFlushTranscriptBytes) ??
    DEFAULT_MEMORY_FLUSH_FORCE_TRANSCRIPT_BYTES;
  let reserveTokensFloor = DEFAULT_AGENT_COMPACTION_RESERVE_TOKENS_FLOOR;
  const contextWindowTokens = normalizeNonNegativeInt(params.contextWindowTokens);
  if (contextWindowTokens !== null && contextWindowTokens > 0) {
    reserveTokensFloor = resolveEffectiveCompactionReserveTokens({
      contextTokenBudget: contextWindowTokens,
      reserveTokens: reserveTokensFloor,
    });
    softThresholdTokens = Math.min(
      softThresholdTokens,
      Math.floor((contextWindowTokens - reserveTokensFloor) / 2),
    );
  }

  const { timeLine, userTimezone } = resolveCronStyleNow(cfg ?? {}, nowMs);
  const dateStamp = formatMemoryDreamingDay(nowMs, userTimezone);
  const relativePath = `memory/${dateStamp}.md`;

  const auxCreateOnlyDir = resolveKnowledgeArticleDir(params.knowledgeArticle);
  const basePrompt = DEFAULT_MEMORY_FLUSH_PROMPT.replaceAll("YYYY-MM-DD", dateStamp);
  const baseSystemPrompt = DEFAULT_MEMORY_FLUSH_SYSTEM_PROMPT.replaceAll("YYYY-MM-DD", dateStamp);
  const prompt = auxCreateOnlyDir
    ? `${basePrompt} ${knowledgeArticlePromptLine(auxCreateOnlyDir)}\n${timeLine}`
    : `${basePrompt}\n${timeLine}`;
  const systemPrompt = auxCreateOnlyDir
    ? `${baseSystemPrompt} Also create new self-contained articles in the shared knowledge base inbox folder; never edit existing files.`
    : baseSystemPrompt;

  return {
    softThresholdTokens,
    forceFlushTranscriptBytes,
    reserveTokensFloor,
    prompt,
    systemPrompt,
    relativePath,
    ...(auxCreateOnlyDir ? { auxCreateOnlyDir } : {}),
  };
}
