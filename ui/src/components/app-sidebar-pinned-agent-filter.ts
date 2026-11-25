// Fork: the sidebar's Pinned section lists the pins of every agent (upstream #201207 scoped them to
// the selected agent in chip mode), with a quick agent filter in its header. The choice is a
// per-browser convenience in localStorage; a pin of an agent that is gone falls back to All.
import { createSignal } from "solid-js";
import type { SidebarPinZone, SidebarRecentSession } from "./app-sidebar-session-types.ts";

const STORAGE_KEY = "openclaw.sidebar.pinnedAgentFilter";

function readStored(): string | null {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

// The value is read at once after a change; the revision makes Solid readers re-run.
let selected: string | null = readStored();
const [revision, setRevision] = createSignal(0, { ownedWrite: true });

/** The chosen agent, or null for All. */
export function readPinnedAgentFilter(): string | null {
  void revision();
  return selected;
}

export function setPinnedAgentFilter(agentId: string | null): void {
  selected = agentId;
  setRevision((value) => value + 1);
  try {
    if (agentId) {
      globalThis.localStorage?.setItem(STORAGE_KEY, agentId);
    } else {
      globalThis.localStorage?.removeItem(STORAGE_KEY);
    }
  } catch {
    // Private windows and blocked storage keep the choice for this page only.
  }
}

export function pinnedRowAgentId(row: Pick<SidebarRecentSession, "key" | "agentId">): string {
  return row.agentId ?? /^agent:([^:]+):/u.exec(row.key)?.[1] ?? "";
}

/** Agents with pins, in pin order. */
export function pinnedAgentIds(rows: readonly SidebarRecentSession[]): string[] {
  return [...new Set(rows.map(pinnedRowAgentId).filter(Boolean))];
}

/** The filter in effect: none while pins belong to one agent or the chosen agent has none. */
export function effectivePinnedAgentFilter(
  rows: readonly SidebarRecentSession[],
  choice: string | null = readPinnedAgentFilter(),
): string | null {
  const agents = pinnedAgentIds(rows);
  return choice && agents.length > 1 && agents.includes(choice) ? choice : null;
}

export function filterPinnedRowsByAgent(
  rows: SidebarRecentSession[],
  choice: string | null = readPinnedAgentFilter(),
): SidebarRecentSession[] {
  const agentId = effectivePinnedAgentFilter(rows, choice);
  return agentId ? rows.filter((row) => pinnedRowAgentId(row) === agentId) : rows;
}

/** Pinned rows of every agent, before the agent filter; archived ones are left out. */
export function sidebarAllPinnedSessionRows(
  zone: Pick<SidebarPinZone, "entries" | "sessionRows">,
  archiveVisibility?: (key: string) => unknown,
): SidebarRecentSession[] {
  return zone.entries.flatMap((entry) => {
    const row =
      entry.type === "session" && !entry.rail ? zone.sessionRows.get(entry.key) : undefined;
    return row && row.archived !== true && !archiveVisibility?.(row.key) ? [row] : [];
  });
}
