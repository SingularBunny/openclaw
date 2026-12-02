import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { useAutoCleanupTempDirTracker } from "../../test/helpers/temp-dir.js";
import * as spawn from "../process/exec-spawn.js";
import * as command from "../process/exec.js";
import { createGitBackup, restoreGitBackupRef } from "./git-backup.js";
import { createStateDatabaseFixture, withBackupStateEnv } from "./git-backup.test-support.js";
import { withDatabase } from "./local-repository.test-support.js";

const roots = useAutoCleanupTempDirTracker(afterEach);
afterEach(() => vi.restoreAllMocks());
// Fork (N22): after the commit, `git reset` refreshes the index of the same large artifacts;
// a fixed 120 s budget made the pre-install backup fail on a real state of a few GB.
const workloads = [
  { bytes: 1, duration: 119_000, deadline: 120_000 },
  { bytes: 256 * 1024 ** 2, duration: 130_000, deadline: 300_000 },
  { bytes: 100 * 1024 ** 3, duration: 86_400_000, deadline: 86_400_000 },
];

it.each(workloads)(
  "converges the index of a $bytes-byte refresh within the same content budget",
  async ({ bytes, duration, deadline }) => {
    const root = roots.make("git-backup-budget-");
    const { stateDir, database } = createStateDatabaseFixture(root);
    const repositoryPath = path.join(root, "repository");
    await withBackupStateEnv({ OPENCLAW_STATE_DIR: stateDir }, async () => {
      const backup = { repositoryPath, stateDir, databases: [database] };
      const initial = await createGitBackup(backup);
      withDatabase(database.path, (source) => source.exec("CREATE TABLE new_content (id INTEGER)"));
      // Exercise real pruning as well as content staging; the pruned files have no size.
      const manifestPath = path.join(repositoryPath, "global", "manifest.json");
      const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
      manifest.tables.retired = { rows: 0, sha256: "0".repeat(64) };
      await fs.writeFile(manifestPath, JSON.stringify(manifest));
      await fs.writeFile(path.join(repositoryPath, "global", "tables", "retired.jsonl"), "");
      await fs.writeFile(path.join(repositoryPath, "operator.txt"), "keep me");
      const lstat = fs.lstat;
      vi.spyOn(fs, "lstat").mockImplementation(async (...args) => {
        const stat = await lstat(...args);
        // Model large serialized artifacts without allocating gigabytes on CI workers.
        if (String(args[0]).endsWith(`${path.sep}schema.sql`)) {
          Object.defineProperty(stat, "size", { value: bytes });
        }
        return stat;
      });
      const run = command.runCommandWithTimeout;
      vi.spyOn(command, "runCommandWithTimeout").mockImplementation(async (argv, options) => {
        // Fixed external I/O latency: exercise the Git error boundary without a real sleep.
        if (argv.includes("reset") && typeof options !== "number") {
          const budget = options.timeoutMs ?? 0;
          if (budget < duration || budget > deadline) {
            return {
              stdout: "",
              stderr: "slow index refresh",
              code: null,
              signal: "SIGTERM",
              killed: true,
              termination: "timeout",
            };
          }
        }
        return await run(argv, options);
      });
      const refreshed = await createGitBackup(backup);
      expect(refreshed.commit).toBeTruthy();
      expect(refreshed.commit).not.toBe(initial.commit);
      expect(await fs.readFile(path.join(repositoryPath, "operator.txt"), "utf8")).toBe("keep me");
      await expect(
        fs.lstat(path.join(repositoryPath, "global", "tables", "retired.jsonl")),
      ).rejects.toMatchObject({ code: "ENOENT" });
    });
  },
);
