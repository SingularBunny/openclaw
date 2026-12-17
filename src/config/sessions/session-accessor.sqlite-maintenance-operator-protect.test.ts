import { expect, it, onTestFinished } from "vitest";
import {
  closeOpenClawAgentDatabaseByPath,
  openOpenClawAgentDatabase,
} from "../../state/openclaw-agent-db.js";
import {
  applySessionEntryLifecycleMutation,
  loadSessionEntry,
  patchSessionEntryCore,
} from "./session-accessor.js";
import { resolveSqliteTargetFromSessionStorePath } from "./session-sqlite-target.js";
import { useTempSessionsFixture } from "./test-helpers.js";
import type { InternalSessionEntry } from "./types.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const fixture = useTempSessionsFixture("openclaw-sqlite-operator-protect-");

it("protects an operator-created conversation chat from age and cap maintenance in the SQLite path (N35)", async () => {
  const storePath = fixture.storePath();
  const now = Date.now();
  const scope = (key: string) => ({ sessionKey: `agent:main:${key}`, storePath });
  const load = (key: string) => loadSessionEntry(scope(key));
  const entries = {
    // Human chat (Control UI / Claude Desktop import), long inactive: must survive.
    "catalog-import:human": {
      sessionId: "human-chat",
      updatedAt: now - 45 * DAY_MS,
      createdVia: "operator",
      createdActor: { type: "human", source: "profile", id: "owner" },
    },
    // Ephemeral dashboard widget, operator-created but disposable: must still age out.
    "dashboard:widget": {
      sessionId: "dashboard-widget",
      updatedAt: now - 45 * DAY_MS,
      createdVia: "operator",
    },
    // A fresh chat so the cap has a non-protected active entry to work on.
    "catalog-import:fresh": {
      sessionId: "fresh-chat",
      updatedAt: now,
      createdVia: "operator",
    },
  } satisfies Record<string, InternalSessionEntry>;
  for (const [key, entry] of Object.entries(entries)) {
    await patchSessionEntryCore(scope(key), () => entry, {
      fallbackEntry: entry,
      replaceEntry: true,
      skipMaintenance: true,
    });
  }
  await applySessionEntryLifecycleMutation({
    storePath,
    maintenanceOverride: {
      archiveDashboardAfterMs: 7 * DAY_MS,
      maxEntries: 1,
      mode: "enforce",
      pruneAfterMs: 30 * DAY_MS,
    },
  });
  const database = openOpenClawAgentDatabase({
    agentId: "main",
    path: resolveSqliteTargetFromSessionStorePath(storePath).path,
  });
  onTestFinished(() => {
    try {
      expect(database.db.isOpen).toBe(false);
    } finally {
      closeOpenClawAgentDatabaseByPath(database.path);
    }
  });
  // The aged human chat is protected from both age-retention and the active-session cap.
  expect(load("catalog-import:human")?.archivedAt).toBeUndefined();
  // The dashboard widget is not a durable human surface and still ages out.
  expect(load("dashboard:widget")).toMatchObject({ archiveReason: "stale-dashboard" });
});
