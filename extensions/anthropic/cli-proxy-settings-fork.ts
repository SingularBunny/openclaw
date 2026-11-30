// Fork (F110): Claude Code applies the `env` of ~/.claude/settings.json over the process env it was
// started with, so a proxy there would beat the proxy profile chosen for this run's model. Settings
// given with `--settings` beat user settings, so such a run gets its proxy env there as well. The
// values go through a private file: a proxy URL may hold a password and argv is world-readable.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** Same name as CLI_MODEL_PROXY_MARKER_ENV in src/infra/net/proxy/proxy-routes.ts. */
const MARKER_ENV = "OPENCLAW_CLI_MODEL_PROXY";
const SETTINGS_ARG = "--settings";
// Claude Code reads both spellings; an empty value means no proxy and hides a user setting.
const PROXY_KEYS = [
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "ALL_PROXY",
  "all_proxy",
  "NO_PROXY",
  "no_proxy",
] as const;

function readSettings(value: string): Record<string, unknown> {
  const text = value.trim().startsWith("{") ? value : readFileSync(value, "utf8");
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Claude CLI --settings is not a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

/** Splits `--settings` out of the arguments; Claude Code takes one, so ours must carry it. */
function takeSettings(args: readonly string[]): {
  rest: string[];
  settings: Record<string, unknown>;
} {
  const rest: string[] = [];
  let settings: Record<string, unknown> = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === SETTINGS_ARG && args[index + 1] !== undefined) {
      settings = readSettings(args[(index += 1)]!);
    } else if (arg.startsWith(`${SETTINGS_ARG}=`)) {
      settings = readSettings(arg.slice(SETTINGS_ARG.length + 1));
    } else {
      rest.push(arg);
    }
  }
  return { rest, settings };
}

/**
 * Arguments and env of a Claude child whose model has a proxy rule; unchanged otherwise. `dispose`
 * removes the private file: call it once the child is gone (Claude Code may read it again).
 */
export function prepareClaudeCliModelProxy(
  args: readonly string[],
  env: Record<string, string>,
): { args: string[]; env: Record<string, string>; dispose: () => void } {
  if (!env[MARKER_ENV]) {
    return { args: [...args], env, dispose: () => {} };
  }
  const childEnv = { ...env };
  delete childEnv[MARKER_ENV];
  const { rest, settings } = takeSettings(args);
  const configuredEnv =
    settings.env && typeof settings.env === "object" && !Array.isArray(settings.env)
      ? settings.env
      : {};
  const proxyEnv = Object.fromEntries(PROXY_KEYS.map((key) => [key, childEnv[key] ?? ""]));
  const dir = mkdtempSync(path.join(tmpdir(), "openclaw-claude-proxy-"));
  const dispose = () => {
    process.off("exit", dispose);
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    const file = path.join(dir, "settings.json");
    writeFileSync(file, JSON.stringify({ ...settings, env: { ...configuredEnv, ...proxyEnv } }), {
      mode: 0o600,
      flag: "wx",
    });
    process.once("exit", dispose);
    return { args: [...rest, SETTINGS_ARG, file], env: childEnv, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
