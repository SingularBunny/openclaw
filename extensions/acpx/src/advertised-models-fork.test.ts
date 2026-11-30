import { createAgentRegistry, createFileSessionStore } from "acpx/runtime";
import { withOpenClawTestState } from "openclaw/plugin-sdk/test-state";
import { expect, it } from "vitest";
import { listAdvertisedAcpModels } from "./advertised-models-fork.js";
import { stripCommandProxyEnv } from "./model-proxy-relay-fork.js";

it("lists the models each agent last advertised, whatever proxy its command named", async () => {
  await withOpenClawTestState({ label: "acpx-known-models" }, async (state) => {
    const store = createFileSessionStore({ stateDir: state.root });
    const argv = (proxy: string) => ["/usr/bin/env", `HTTPS_PROXY=${proxy}`, "junie", "--acp=true"];
    const save = (name: string, agentArgv: string[], models?: string[]) =>
      store.save({
        schema: "acpx.session.v1",
        acpxRecordId: name,
        name,
        acpSessionId: name,
        agentCommand: agentArgv.join(" "),
        agentArgv,
        cwd: state.root,
        createdAt: new Date(0).toISOString(),
        lastUsedAt: new Date(0).toISOString(),
        lastSeq: 0,
        eventLog: {},
        messages: [],
        updated_at: new Date(0).toISOString(),
        cumulative_token_usage: {},
        request_token_usage: {},
        ...(models
          ? { acpx: { available_models: models, available_model_names: { m1: "Model 1" } } }
          : {}),
      } as unknown as Parameters<typeof store.save>[0]);
    await save("agent:main:acp:one", argv("http://old:1"), ["m1", "m2"]);
    await save("agent:main:acp:two", ["other"], ["x"]);
    await save("agent:main:acp:three", argv("http://new:2"));
    const source = {
      stateDir: state.root,
      agents: ["junie", "idle"],
      registry: createAgentRegistry({
        overrides: { junie: argv("http://new:2"), idle: ["idle-agent"] },
      }),
    };
    expect(stripCommandProxyEnv(argv("http://old:1")).command).toEqual([
      "/usr/bin/env",
      "junie",
      "--acp=true",
    ]);
    expect(await listAdvertisedAcpModels(source)).toEqual([
      { agent: "junie", models: [{ id: "m1", name: "Model 1" }, { id: "m2" }] },
    ]);
    expect(await listAdvertisedAcpModels(undefined)).toEqual([]);
  });
});
