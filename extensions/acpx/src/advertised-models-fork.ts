// Fork (F110): the models each ACP agent last advertised, read from its newest session record, for
// pages that set something per ACP model (`acp:<agent>/<model id>` in OPENCLAW_MODEL_PROXY). No
// agent is started, so an agent that never had a session is not listed.
import fs from "node:fs/promises";
import path from "node:path";
import { createFileSessionStore, type AcpAgentRegistry } from "acpx/runtime";
import { splitCommandParts } from "./command-line.js";
import { stripCommandProxyEnv } from "./model-proxy-relay-fork.js";

export type AcpAgentModels = {
  agent: string;
  models: { id: string; name?: string }[];
};

type Source = { stateDir: string; agents: readonly string[]; registry: AcpAgentRegistry };

const MAX_RECORDS = 60;
let source: Source | undefined;

/** The running ACPX service; undefined when it stops. */
export function setAdvertisedModelsSource(next: Source | undefined): void {
  source = next;
}

export async function listAdvertisedAcpModels(
  from: Source | undefined = source,
): Promise<AcpAgentModels[]> {
  if (!from) {
    return [];
  }
  const commands = new Map<string, string[]>();
  for (const agent of from.agents) {
    try {
      const command = splitCommandParts(from.registry.resolve(agent));
      commands.set(agent, stripCommandProxyEnv(command).command);
    } catch {
      // An agent that cannot be resolved has no sessions to read.
    }
  }
  const dir = path.join(from.stateDir, "sessions");
  const names = (await fs.readdir(dir).catch(() => [])).filter((name) => name.endsWith(".json"));
  const files = await Promise.all(
    names.map(async (name) => ({
      id: decodeURIComponent(name.slice(0, -".json".length)),
      at: await fs.stat(path.join(dir, name)).then(
        (stat) => stat.mtimeMs,
        () => 0,
      ),
    })),
  );
  const store = createFileSessionStore({ stateDir: from.stateDir });
  const found = new Map<string, AcpAgentModels>();
  for (const { id } of files.toSorted((a, b) => b.at - a.at).slice(0, MAX_RECORDS)) {
    if (found.size === commands.size) {
      break;
    }
    const record = await store.load(id).catch(() => undefined);
    const advertised = record?.acpx?.available_models ?? [];
    if (!record || advertised.length === 0) {
      continue;
    }
    const own = stripCommandProxyEnv(record.agentArgv ?? record.agentCommand).command;
    const agent = [...commands].find(
      ([name, command]) =>
        !found.has(name) &&
        command.length <= own.length &&
        command.every((part, index) => part === own[index]),
    )?.[0];
    if (agent) {
      const labels = record.acpx?.available_model_names ?? {};
      found.set(agent, {
        agent,
        models: advertised.map((model) => {
          const name = labels[model];
          return name && name !== model ? { id: model, name } : { id: model };
        }),
      });
    }
  }
  return [...found.values()].toSorted((a, b) => a.agent.localeCompare(b.agent));
}
