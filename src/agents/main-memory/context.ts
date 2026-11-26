// Fork: the owner's rules and memory of the agent's MAIN model for every other model or runtime
// that answers the agent's chats (an OpenRouter or DeepSeek model, a local model, another CLI).
// The main model reads its own files natively and gets nothing here. Which files: the main
// runtime's adapter (adapters.ts). The files join Project Context after the workspace bootstrap
// files, so the cached prompt prefix stays the same while they do not change; a missing file is
// skipped without a word, a file over the budget is cut with a note that names it.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import {
  isDefaultAgentRuntimeId,
  normalizeEmbeddedAgentRuntime,
  OPENCLAW_AGENT_RUNTIME_ID,
} from "../agent-runtime-id.js";
import type { EmbeddedContextFile } from "../embedded-agent-helpers/context-file.js";
import {
  MAIN_MEMORY_ADAPTERS,
  resolveMainMemoryAdapter,
  type MainMemoryAdapter,
} from "./adapters.js";

/** Default character budget for all main-memory files together. */
export const MAIN_MEMORY_DEFAULT_MAX_CHARS = 24_000;
/** Path label of the rules entry (it is not a file). */
export const MAIN_MEMORY_RULES_PATH = "Owner rules (the agent's main model memory)";

type MainMemoryConfig = { enabled?: boolean; maxChars?: number; runtime?: string } | undefined;

export type MainMemorySettings = { enabled: boolean; maxChars: number; runtime?: string };

/** `agents.entries.<id>.mainMemory` over `agents.defaults.mainMemory`; on unless set to false. */
export function resolveMainMemorySettings(
  config: OpenClawConfig | undefined,
  agentId: string | undefined,
): MainMemorySettings {
  const defaults = (config?.agents?.defaults as { mainMemory?: MainMemoryConfig } | undefined)
    ?.mainMemory;
  const entries = config?.agents?.entries as
    | Record<string, { mainMemory?: MainMemoryConfig } | undefined>
    | undefined;
  const entry = agentId ? entries?.[agentId]?.mainMemory : undefined;
  const runtime = entry?.runtime ?? defaults?.runtime;
  return {
    enabled: entry?.enabled ?? defaults?.enabled ?? true,
    maxChars: entry?.maxChars ?? defaults?.maxChars ?? MAIN_MEMORY_DEFAULT_MAX_CHARS,
    ...(runtime ? { runtime } : {}),
  };
}

/**
 * The runtime that actually runs the model. An unset runtime resolves to `auto` (harness policy);
 * by the time it reaches here the runtime metadata has already turned an implicit provider harness
 * (Codex for OpenAI) into its id, so what is left of `auto`/`default`/empty runs inside OpenClaw.
 */
function normalizeRuntime(runtime: string | undefined): string {
  const normalized = normalizeEmbeddedAgentRuntime(runtime?.trim().toLowerCase());
  return isDefaultAgentRuntimeId(normalized) ? OPENCLAW_AGENT_RUNTIME_ID : normalized;
}

function displayPath(filePath: string, homeDir: string): string {
  const relative = path.relative(homeDir, filePath);
  return relative && !relative.startsWith("..") && !path.isAbsolute(relative)
    ? `~/${relative.split(path.sep).join("/")}`
    : filePath;
}

async function readTextFile(filePath: string): Promise<string | undefined> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      return undefined;
    }
    const text = await fs.readFile(filePath, "utf8");
    return text.trim() ? text : undefined;
  } catch {
    return undefined;
  }
}

/** The rules entry: what was loaded and why, where lessons go, and when a task is done. */
export function mainMemoryRulesText(adapter: MainMemoryAdapter, lessons: string): string {
  return [
    `The owner keeps rules and lessons in the memory of this agent's main model (${adapter.label}).`,
    "The files of it that exist are loaded above. They apply to you as well, whatever model you are,",
    "and win over your own habits.",
    "",
    lessons,
    "- **Done.** Say a task is done only after you checked the real goal where the owner will see it:",
    "  the running program, the page in the browser, the live chat. Passing tests or a command that",
    "  exited 0 are evidence, not the result. If you could not check the goal, say what is left",
    "  unverified.",
  ].join("\n");
}

/**
 * Context files with the main model's rules and memory for one run of another model or runtime.
 * Empty when the setting is off, when the run is the main runtime itself, or when the main
 * runtime keeps no such files on this machine.
 */
export async function loadMainMemoryContextFiles(params: {
  config?: OpenClawConfig;
  agentId?: string;
  /** The runtime of this run (`openclaw` for models inside OpenClaw, a CLI backend id). */
  currentRuntime: string;
  /** The agent's main runtime when the caller already knows it (else the setting's `runtime`). */
  mainRuntime?: string;
  projectDir: string;
  workspaceDir: string;
  loadedContextFiles: readonly EmbeddedContextFile[];
  homeDir?: string;
  adapters?: readonly MainMemoryAdapter[];
}): Promise<EmbeddedContextFile[]> {
  const settings = resolveMainMemorySettings(params.config, params.agentId);
  const mainRuntime = settings.runtime ?? params.mainRuntime;
  if (
    !settings.enabled ||
    !mainRuntime ||
    normalizeRuntime(mainRuntime) === normalizeRuntime(params.currentRuntime)
  ) {
    return [];
  }
  const adapter = resolveMainMemoryAdapter(
    normalizeRuntime(mainRuntime),
    params.adapters ?? MAIN_MEMORY_ADAPTERS,
  );
  const homeDir = params.homeDir ?? os.homedir();
  const sources = adapter.sources({
    homeDir,
    projectDir: path.resolve(params.projectDir),
    workspaceDir: path.resolve(params.workspaceDir),
    loadedPaths: params.loadedContextFiles.map((file) => file.path),
  });
  if (!sources) {
    return [];
  }
  const files: EmbeddedContextFile[] = [];
  const seen = new Set<string>();
  let remaining = Math.max(0, settings.maxChars);
  for (const candidate of sources.files) {
    const key = path.resolve(candidate);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const text = await readTextFile(candidate);
    if (text === undefined) {
      continue;
    }
    const shown = displayPath(candidate, homeDir);
    if (text.length <= remaining) {
      files.push({ path: shown, content: text });
      remaining -= text.length;
      continue;
    }
    const cut = text.slice(0, remaining);
    files.push({
      path: shown,
      content: `${cut}\n\n[Truncated by OpenClaw: ${text.length - cut.length} more characters; read ${shown} for the rest.]`,
    });
    remaining = 0;
  }
  files.push({
    path: MAIN_MEMORY_RULES_PATH,
    content: mainMemoryRulesText(adapter, sources.lessons),
  });
  return files;
}
