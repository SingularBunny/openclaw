/** Lifecycle of the N24 season-review managed cron: add / noop / update / disable / prune. */
import { resolveSeasonReviewConfig } from "openclaw/plugin-sdk/memory-core-host-status";
import { describe, expect, it } from "vitest";
import { MANAGED_SEASON_DECLARATION_KEY } from "./dreaming-cron-contract.js";
import { type CronServiceLike, reconcileManagedSeasonReviewCronJob } from "./dreaming-cron.js";

const logger = { info() {}, warn() {}, error() {} };

type Job = { id: string } & Record<string, unknown>;

function fakeCron(initial: Job[] = []) {
  const jobs: Job[] = initial.map((j) => ({ ...j }));
  const calls = { add: [] as unknown[], update: [] as { id: string; patch: unknown }[], remove: [] as string[] };
  let seq = jobs.length;
  const cron: CronServiceLike = {
    list: async () => jobs.map((j) => ({ ...j })) as never,
    add: async (input) => {
      calls.add.push(input);
      jobs.push({ id: `added-${(seq += 1)}`, ...(input as Record<string, unknown>) });
    },
    update: async (id, patch) => {
      calls.update.push({ id, patch });
    },
    remove: async (id) => {
      const i = jobs.findIndex((j) => j.id === id);
      if (i >= 0) {
        jobs.splice(i, 1);
        return { removed: true };
      }
      return { removed: false };
    },
  };
  return { cron, calls, jobs };
}

const cfg = resolveSeasonReviewConfig(undefined);

describe("reconcileManagedSeasonReviewCronJob", () => {
  it("reports unavailable when there is no cron service", async () => {
    const r = await reconcileManagedSeasonReviewCronJob({ cron: null, config: cfg, logger });
    expect(r.status).toBe("unavailable");
  });

  it("adds the season cron when none exists, with the quarterly schedule and protocol payload", async () => {
    const { cron, calls } = fakeCron();
    const r = await reconcileManagedSeasonReviewCronJob({ cron, config: cfg, logger });
    expect(r.status).toBe("added");
    expect(calls.add).toHaveLength(1);
    const job = calls.add[0] as Record<string, any>;
    expect(job.declarationKey).toBe(MANAGED_SEASON_DECLARATION_KEY);
    expect(job.schedule.expr).toBe(cfg.frequency);
    expect(job.payload.kind).toBe("agentTurn");
    expect(job.payload.message).toMatch(/kb-review protocol/i);
  });

  it("is a noop when the existing cron already matches the desired spec", async () => {
    const { cron, calls } = fakeCron();
    await reconcileManagedSeasonReviewCronJob({ cron, config: cfg, logger }); // add
    const r = await reconcileManagedSeasonReviewCronJob({ cron, config: cfg, logger }); // converge
    expect(r.status).toBe("noop");
    expect(calls.update).toHaveLength(0);
  });

  it("updates when an existing managed cron drifts (wrong schedule)", async () => {
    const { cron, calls } = fakeCron([
      {
        id: "old",
        declarationKey: MANAGED_SEASON_DECLARATION_KEY,
        name: "Memory Season Review",
        schedule: { kind: "cron", expr: "0 0 1 1 *" },
        sessionTarget: "isolated",
        wakeMode: "now",
        payload: { kind: "agentTurn", message: "stale", lightContext: false },
      },
    ]);
    const r = await reconcileManagedSeasonReviewCronJob({ cron, config: cfg, logger });
    expect(r.status).toBe("updated");
    expect(calls.update).toHaveLength(1);
  });

  it("removes the season cron when disabled", async () => {
    const { cron } = fakeCron([
      { id: "x", declarationKey: MANAGED_SEASON_DECLARATION_KEY, schedule: { kind: "cron", expr: cfg.frequency } },
    ]);
    const r = await reconcileManagedSeasonReviewCronJob({
      cron,
      config: resolveSeasonReviewConfig({ enabled: false }),
      logger,
    });
    expect(r.status).toBe("disabled");
    expect(r.removed).toBe(1);
  });

  it("prunes duplicate managed season crons, keeping one", async () => {
    const dup = (id: string): Job => ({
      id,
      declarationKey: MANAGED_SEASON_DECLARATION_KEY,
      name: "Memory Season Review",
      schedule: { kind: "cron", expr: cfg.frequency },
      sessionTarget: "isolated",
      wakeMode: "now",
      payload: { kind: "agentTurn", message: "stale", lightContext: false },
    });
    const { cron, calls } = fakeCron([dup("a"), dup("b"), dup("c")]);
    const r = await reconcileManagedSeasonReviewCronJob({ cron, config: cfg, logger });
    expect(r.removed).toBe(2); // two duplicates pruned, one kept (then updated to desired)
    expect(calls.update.length).toBeLessThanOrEqual(1);
  });
});
