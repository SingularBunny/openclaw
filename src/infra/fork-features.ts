// Fork (F110): process-wide list of fork capabilities, for plugins that must not offer a setting
// an older fork Gateway would reject. Plugins read it with
// `globalThis[Symbol.for("openclaw.fork.features")]?.has("<id>")`. Ids:
// - `proxy-route-urls`: OPENCLAW_PROXY_ROUTES URL targets route their hosts through that proxy URL
//   (older forks accept only the managed proxy URL there).
// - `limit-continue`: a chat stopped by a usage limit goes on after the reset (OPENCLAW_LIMIT_CONTINUE).
// - `chat-upload`: a chat streams a file of any size to the Gateway's disk (OPENCLAW_CHAT_UPLOAD_MAX_MB).
import { resolveGlobalSingleton } from "../shared/global-singleton.js";

export const FORK_FEATURES_KEY = Symbol.for("openclaw.fork.features");

const FEATURES = resolveGlobalSingleton(FORK_FEATURES_KEY, (): Set<string> => new Set());

/** Marks a fork capability as present in this process. */
export function registerForkFeature(id: string): void {
  FEATURES.add(id);
}

/** True when this process registered the fork capability. */
export function hasForkFeature(id: string): boolean {
  return FEATURES.has(id);
}
