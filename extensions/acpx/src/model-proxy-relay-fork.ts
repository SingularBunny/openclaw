// Fork (F110): the per-model proxy of ACP sessions. A session of an agent with
// `acp:<agent>/…` rules in OPENCLAW_MODEL_PROXY gets its own loopback relay (gateway side:
// src/infra/net/proxy/acp-proxy-relay.ts) before its process starts. The process gets only the
// relay's address; the relay follows the model in the session record. Nothing about the relay
// reaches disk: the record keeps the configured command and its own environment.
import type { AcpSessionRecord, AcpSessionStore } from "acpx/runtime";
import { hasAcpModelProxyRules, startAcpProxyRelay } from "openclaw/plugin-sdk/acp-runtime";
import { renderAgentCommand, splitCommandParts, type AcpxAgentCommand } from "./command-line.js";

type Relay = Awaited<ReturnType<typeof startAcpProxyRelay>>;
type RelaySession = {
  relay?: Relay;
  agentProxyUrl?: string;
  model?: string;
  activeTurns: number;
  /** The command the live process was started with. */
  live?: string[];
  processes: number;
  released: boolean;
};

const PROXY_VARS = new Set(["https_proxy", "http_proxy", "all_proxy", "no_proxy"]);
const isProxyVar = (name: string) => PROXY_VARS.has(name.toLowerCase());
/** Also a variable switched off by the Proxy page: a leading underscore. */
const isProxyVarOrParked = (name: string) => isProxyVar(name.replace(/^_/, ""));

export type StrippedProxyEnv = {
  command: string[];
  proxyUrl?: string;
  noProxy?: string;
  /** `env -i`: the process would not see the relay either. */
  ignoresEnvironment: boolean;
};

/** Takes the proxy variables out of an `env NAME=value … program` command. */
export function stripCommandProxyEnv(
  command: AcpxAgentCommand,
  matches: (name: string) => boolean = isProxyVar,
): StrippedProxyEnv {
  const parts = splitCommandParts(command);
  if ((parts[0]?.split(/[\\/]/).pop() ?? "") !== "env") {
    return { command: parts, ignoresEnvironment: false };
  }
  const kept = [parts[0]!];
  const found = new Map<string, string>();
  let ignoresEnvironment = false;
  let index = 1;
  for (; index < parts.length; index += 1) {
    const part = parts[index]!;
    const unset = part === "-u" || part === "--unset" ? parts[index + 1] : undefined;
    const joined = /^(?:-u|--unset=)([A-Za-z_][A-Za-z0-9_]*)$/.exec(part)?.[1];
    const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/.exec(part);
    if (unset !== undefined) {
      index += 1;
      if (!matches(unset)) {
        kept.push(part, unset);
      }
    } else if (joined !== undefined) {
      if (!matches(joined)) {
        kept.push(part);
      }
    } else if (assignment) {
      if (matches(assignment[1]!)) {
        found.set(assignment[1]!.toLowerCase(), assignment[2]!.trim());
      } else {
        kept.push(part);
      }
    } else if (part === "-" || part === "-i" || part === "--ignore-environment") {
      ignoresEnvironment = true;
      kept.push(part);
    } else {
      break;
    }
  }
  const proxyUrl = ["https_proxy", "all_proxy", "http_proxy"]
    .map((name) => found.get(name))
    .find((value) => value && /^https?:\/\//i.test(value) && URL.canParse(value));
  const noProxy = found.get("no_proxy");
  return {
    command: [...kept, ...parts.slice(index)],
    ...(proxyUrl ? { proxyUrl } : {}),
    ...(noProxy ? { noProxy } : {}),
    ignoresEnvironment,
  };
}

/**
 * The command without its proxy settings: what decides that a saved session belongs to this agent.
 * Turning the proxy off and on or changing its address is not another agent.
 */
export function proxyFreeCommand(command: AcpxAgentCommand): string[] {
  const stripped = stripCommandProxyEnv(command, isProxyVarOrParked).command;
  const parts =
    baseName(stripped[0]) === "env" && isProgram(stripped[1]) ? stripped.slice(1) : stripped;
  return baseName(parts[0]) === "junie-via-pool" && parts[1] === "--no-proxy"
    ? [parts[0]!, ...parts.slice(2)]
    : parts;
}

const baseName = (part: string | undefined) => part?.split(/[\\/]/).pop() ?? "";
// An `env` left with nothing to set only runs its program.
const isProgram = (part: string | undefined) =>
  part !== undefined && !part.startsWith("-") && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(part);

/** The record's command carried over to `current`, when they differ only in proxy settings. */
function withCurrentProxy(
  recorded: readonly string[],
  current: readonly string[],
): string[] | undefined {
  const own = proxyFreeCommand([...recorded]);
  const wanted = proxyFreeCommand([...current]);
  // Leases and Codex options follow the configured command.
  return startsWith(own, wanted) ? [...current, ...own.slice(wanted.length)] : undefined;
}

/** Whether a recorded command is the configured one, proxy settings aside. */
export function isSameAgentCommand(
  recorded: AcpxAgentCommand,
  configured: AcpxAgentCommand,
): boolean {
  return withCurrentProxy(splitCommandParts(recorded), splitCommandParts(configured)) !== undefined;
}

function startsWith(command: readonly string[], prefix: readonly string[]): boolean {
  return prefix.length <= command.length && prefix.every((part, index) => command[index] === part);
}

function replacePrefix(
  record: AcpSessionRecord,
  from: readonly string[],
  to: readonly string[],
): Pick<AcpSessionRecord, "agentCommand" | "agentArgv"> | undefined {
  // OpenClaw always persists argv; leases and Codex options are appended to it.
  return record.agentArgv && startsWith(record.agentArgv, from)
    ? ((argv) => ({ agentCommand: renderAgentCommand(argv), agentArgv: argv }))([
        ...to,
        ...record.agentArgv.slice(from.length),
      ])
    : undefined;
}

/** The model an ACP session record says the agent uses now. */
function recordModel(record: AcpSessionRecord): string | undefined {
  return record.acpx?.current_model_id?.trim() || undefined;
}

export class AcpxModelProxyRelays {
  private readonly sessions = new Map<string, RelaySession>();
  /** Outlives a session: a late write of its record must still store the configured command. */
  private readonly commands = new Map<string, { original: string[]; launched: string[] }>();
  private readonly issuedUrls = new Set<string>();

  constructor(private readonly log?: (message: string) => void) {}

  /**
   * Decides once per session, before its process starts, whether it runs through a relay, and
   * returns the command to launch. A session that started without one keeps its own proxy until its
   * process is replaced (a closed session, a Gateway restart).
   */
  async prepare(params: {
    resource: string;
    agent: string;
    command: AcpxAgentCommand | undefined;
    model?: string;
  }): Promise<{ command: AcpxAgentCommand | undefined; env?: Record<string, string> }> {
    const { command, resource } = params;
    if (!command) {
      return { command };
    }
    const stripped = stripCommandProxyEnv(command);
    let session = this.sessions.get(resource);
    if (!session) {
      session = { activeTurns: 0, processes: 0, released: false };
      this.sessions.set(resource, session);
      if (hasAcpModelProxyRules(params.agent)) {
        if (stripped.ignoresEnvironment) {
          this.log?.(
            `ACP agent ${params.agent} clears its environment (env -i): its models keep the agent's own proxy`,
          );
        } else {
          const owner = session;
          try {
            owner.relay = await startAcpProxyRelay({
              agent: params.agent,
              getModelId: () => owner.model,
              getAgentProxyUrl: () => owner.agentProxyUrl,
              ...(stripped.noProxy ? { noProxy: stripped.noProxy } : {}),
            });
          } catch (error) {
            this.sessions.delete(resource);
            throw error;
          }
          this.issuedUrls.add(owner.relay.env.HTTPS_PROXY!);
        }
      }
    }
    session.released = false;
    const original = splitCommandParts(command);
    const launched = session.relay ? stripped.command : original;
    this.commands.set(resource, { original, launched });
    if (!session.relay) {
      return { command };
    }
    session.agentProxyUrl = stripped.proxyUrl;
    session.model ??= params.model?.trim() || undefined;
    return { command: stripped.command, env: { ...session.relay.env } };
  }

  /** The live process of this session was started with other proxy settings. */
  hasStaleProxy(resource: string): boolean {
    const live = this.sessions.get(resource)?.live;
    const launched = this.commands.get(resource)?.launched;
    return Boolean(
      live &&
      launched &&
      renderAgentCommand(live) !== renderAgentCommand(launched) &&
      isSameAgentCommand(live, launched),
    );
  }

  isPrepared(resource: string): boolean {
    return this.sessions.has(resource);
  }

  /** The record as the runtime sees it: with the relay's command and environment. */
  expose<T extends AcpSessionRecord | undefined>(record: T): T {
    const resource = record && (record.name ?? record.acpxRecordId);
    const session = resource ? this.sessions.get(resource) : undefined;
    const commands = resource ? this.commands.get(resource) : undefined;
    if (!record || !session || !commands) {
      return record;
    }
    // A record saved with other proxy settings is the same agent; a live process keeps the command
    // it was started with, so that a change replaces it.
    const argv =
      record.agentArgv && withCurrentProxy(record.agentArgv, session.live ?? commands.launched);
    const command = argv ? { agentCommand: renderAgentCommand(argv), agentArgv: argv } : {};
    if (!session.relay) {
      return argv && command.agentCommand !== record.agentCommand
        ? { ...record, ...command }
        : record;
    }
    session.model = recordModel(record) ?? session.model;
    return {
      ...record,
      ...command,
      acpx: {
        ...record.acpx,
        session_options: {
          ...record.acpx?.session_options,
          env: { ...record.acpx?.session_options?.env, ...session.relay.env },
        },
      },
    };
  }

  /** The record as it is stored: the configured command, no relay address or credential. */
  conceal(record: AcpSessionRecord): AcpSessionRecord {
    const resource = record.name ?? record.acpxRecordId;
    const session = this.sessions.get(resource);
    const commands = this.commands.get(resource);
    if (session?.relay) {
      session.model = recordModel(record) ?? session.model;
      if (session.activeTurns === 0) {
        session.relay.sync();
      }
    }
    const env = record.acpx?.session_options?.env;
    const command = commands
      ? replacePrefix(record, commands.launched, commands.original)
      : undefined;
    const hasRelayEnv = env && Object.values(env).some((value) => this.issuedUrls.has(value));
    if (!hasRelayEnv) {
      return command ? { ...record, ...command } : record;
    }
    const keptEnv = Object.fromEntries(Object.entries(env).filter(([name]) => !isProxyVar(name)));
    const { env: _env, ...options } = record.acpx!.session_options!;
    const keptOptions = {
      ...options,
      ...(Object.keys(keptEnv).length > 0 ? { env: keptEnv } : {}),
    };
    const { session_options: _options, ...acpx } = record.acpx!;
    return {
      ...record,
      ...command,
      acpx: {
        ...acpx,
        ...(Object.keys(keptOptions).length > 0 ? { session_options: keptOptions } : {}),
      },
    };
  }

  wrapStore(store: AcpSessionStore): AcpSessionStore {
    return {
      load: async (sessionId) => this.expose(await store.load(sessionId)),
      save: (record) => store.save(this.conceal(record)),
    };
  }

  /** A turn starts: connections of an earlier model or rule end now. Returns the turn's end. */
  beginTurn(resource: string): () => void {
    const session = this.sessions.get(resource);
    if (!session?.relay) {
      return () => {};
    }
    if (session.activeTurns === 0) {
      session.relay.sync();
    }
    session.activeTurns += 1;
    let ended = false;
    return () => {
      if (!ended) {
        ended = true;
        session.activeTurns -= 1;
        void this.closeReleased(resource, session).catch(() => undefined);
      }
    };
  }

  processStarted(resource: string): void {
    const session = this.sessions.get(resource);
    if (session) {
      session.processes += 1;
      session.live = this.commands.get(resource)?.launched;
    }
  }

  async processExited(resource: string): Promise<void> {
    const session = this.sessions.get(resource);
    if (session) {
      session.processes = Math.max(0, session.processes - 1);
      if (session.processes === 0) {
        session.live = undefined;
      }
      await this.closeReleased(resource, session);
    }
  }

  /** The session is closed; its relay ends with its last process. */
  async release(resource: string): Promise<void> {
    const session = this.sessions.get(resource);
    if (session) {
      session.released = true;
      await this.closeReleased(resource, session);
    }
  }

  private async closeReleased(resource: string, session: RelaySession): Promise<void> {
    if (!session.released || session.processes > 0 || session.activeTurns > 0) {
      return;
    }
    if (this.sessions.get(resource) === session) {
      this.sessions.delete(resource);
    }
    await session.relay?.close();
  }

  async shutdown(): Promise<void> {
    const sessions = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.allSettled(sessions.map((session) => session.relay?.close()));
  }
}
