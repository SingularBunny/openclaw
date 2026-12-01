// Fork (N20): a turn that stopped for a usage limit waits for the reset and then goes on by itself.
// The holds are kept in a file, so a Gateway restart in between does not lose them. Continuing is
// off unless OPENCLAW_LIMIT_CONTINUE is 1; it is read when the limit resets.
import { registerForkFeature } from "../infra/fork-features.js";
import { tryReadJsonObjectSync, writeTextAtomic } from "../infra/json-files.js";

registerForkFeature("limit-continue");

export const USAGE_LIMIT_CONTINUE_TEXT =
  "The usage limit that stopped you has reset. Continue your work: check the current state of anything that was in progress before repeating it. If nothing is left to do, say so in one line.";

/** Reset times are rounded to a second by providers and clocks differ a little. */
const RESET_MARGIN_MS = 60_000;
/** A hold found this long after its reset is stale: the Gateway was off, the context has moved on. */
const MAX_LATE_MS = 12 * 3_600_000;

export type UsageLimitHold = {
  sessionKey: string;
  sessionId: string;
  agentId: string;
  storePath: string;
  provider: string;
  resetAt: number;
  heldAt: number;
};

/** What the session looks like when its limit has reset. */
export type HeldSessionState = {
  sessionId?: string;
  /** Start of the latest run. */
  startedAt?: number;
  running: boolean;
  stoppedByUser: boolean;
  resumable: boolean;
};

export function usageLimitContinueEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(1|true|on|yes)$/iu.test(env.OPENCLAW_LIMIT_CONTINUE?.trim() ?? "");
}

function isHold(value: unknown): value is UsageLimitHold {
  const hold = value as Partial<UsageLimitHold> | null;
  return (
    typeof hold === "object" &&
    hold !== null &&
    [hold.sessionKey, hold.sessionId, hold.agentId, hold.storePath, hold.provider].every(
      (field) => typeof field === "string" && field !== "",
    ) &&
    Number.isFinite(hold.resetAt) &&
    Number.isFinite(hold.heldAt)
  );
}

/** Why a held session must not be continued; undefined when it may. */
export function heldSessionObstacle(
  hold: UsageLimitHold,
  state: HeldSessionState,
): string | undefined {
  if (state.sessionId !== hold.sessionId) {
    return "the chat was reset";
  }
  if (!state.resumable) {
    return "the chat cannot be resumed";
  }
  if (state.running || (state.startedAt ?? 0) > hold.heldAt) {
    return "the chat has gone on";
  }
  return state.stoppedByUser ? "the turn was stopped by the user" : undefined;
}

export class UsageLimitHolds {
  private readonly holds = new Map<string, UsageLimitHold>();
  private writing: Promise<unknown> = Promise.resolve();
  private releasing = false;

  constructor(
    private readonly file: string,
    private readonly warn: (message: string) => void,
  ) {
    const saved = tryReadJsonObjectSync(file)?.holds;
    for (const hold of Array.isArray(saved) ? saved.filter(isHold) : []) {
      this.holds.set(this.id(hold), hold);
    }
  }

  list(): UsageLimitHold[] {
    return [...this.holds.values()];
  }

  /** One hold per chat: the latest. */
  async add(hold: UsageLimitHold): Promise<void> {
    this.holds.set(this.id(hold), hold);
    await this.save();
  }

  /** Continues the chats whose limit has reset. */
  async release(deps: {
    read: (hold: UsageLimitHold) => Promise<HeldSessionState>;
    resume: (hold: UsageLimitHold, text: string) => Promise<void>;
    now?: number;
    enabled?: boolean;
  }): Promise<void> {
    if (this.releasing) {
      return;
    }
    this.releasing = true;
    try {
      const now = deps.now ?? Date.now();
      const due = this.list().filter((hold) => hold.resetAt + RESET_MARGIN_MS <= now);
      for (const hold of due) {
        // Dropped before the turn starts: a crash in between must not continue a chat twice.
        if (this.holds.get(this.id(hold)) === hold) {
          this.holds.delete(this.id(hold));
        }
        await this.save();
        if (!(deps.enabled ?? usageLimitContinueEnabled()) || now - hold.resetAt > MAX_LATE_MS) {
          continue;
        }
        try {
          const obstacle = heldSessionObstacle(hold, await deps.read(hold));
          if (!obstacle) {
            await deps.resume(hold, USAGE_LIMIT_CONTINUE_TEXT);
          }
        } catch (error) {
          this.warn(`not continued after the usage limit: ${hold.sessionKey}: ${String(error)}`);
        }
      }
    } finally {
      this.releasing = false;
    }
  }

  private id(hold: UsageLimitHold): string {
    return JSON.stringify([hold.storePath, hold.sessionKey]);
  }

  private async save(): Promise<void> {
    const text = `${JSON.stringify({ holds: this.list() }, null, 2)}\n`;
    this.writing = this.writing
      .then(() => writeTextAtomic(this.file, text, { mode: 0o600 }))
      .catch((error: unknown) => this.warn(`usage limit holds not saved: ${String(error)}`));
    await this.writing;
  }
}
