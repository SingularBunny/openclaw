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
  processes: number;
  released: boolean;
};

const PROXY_VARS = new Set(["https_proxy", "http_proxy", "all_proxy", "no_proxy"]);
const isProxyVar = (name: string) => PROXY_VARS.has(name.toLowerCase());

export type StrippedProxyEnv = {
  command: string[];
  proxyUrl?: string;
  noProxy?: string;
  /** `env -i`: the process would not see the relay either. */
  ignoresEnvironment: boolean;
};

/** Takes the proxy variables out of an `env NAME=value … program` command. */
export function stripCommandProxyEnv(command: AcpxAgentCommand): StrippedProxyEnv {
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
      if (!isProxyVar(unset)) {
        kept.push(part, unset);
      }
    } else if (joined !== undefined) {
      if (!isProxyVar(joined)) {
        kept.push(part);
      }
    } else if (assignment) {
      if (isProxyVar(assignment[1]!)) {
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
    if (!session.relay) {
      return { command };
    }
    this.commands.set(resource, {
      original: splitCommandParts(command),
      launched: stripped.command,
    });
    session.agentProxyUrl = stripped.proxyUrl;
    session.model ??= params.model?.trim() || undefined;
    return { command: stripped.command, env: { ...session.relay.env } };
  }

  isPrepared(resource: string): boolean {
    return this.sessions.has(resource);
  }

  /** The record as the runtime sees it: with the relay's command and environment. */
  expose<T extends AcpSessionRecord | undefined>(record: T): T {
    const resource = record && (record.name ?? record.acpxRecordId);
    const session = resource ? this.sessions.get(resource) : undefined;
    const commands = resource ? this.commands.get(resource) : undefined;
    if (!record || !session?.relay || !commands) {
      return record;
    }
    session.model = recordModel(record) ?? session.model;
    const own = record.agentArgv ? stripCommandProxyEnv(record.agentArgv).command : undefined;
    return {
      ...record,
      // A record saved with another proxy address is the same agent.
      ...(own && startsWith(own, commands.launched)
        ? { agentCommand: renderAgentCommand(own), agentArgv: own }
        : {}),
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
    }
  }

  async processExited(resource: string): Promise<void> {
    const session = this.sessions.get(resource);
    if (session) {
      session.processes = Math.max(0, session.processes - 1);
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
