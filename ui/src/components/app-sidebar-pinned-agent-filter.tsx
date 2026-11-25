// Fork: the agent filter in the Pinned header: All, or one agent with pins. Shown while pins
// belong to more than one agent.
import { createMemo, For, Show } from "solid-js";
import { registerSidebarPinsEnglish } from "../i18n/locales/en-sidebar-pins.ts";
import { normalizeAgentLabel } from "../lib/agents/display.ts";
import { registerEnglishCatalog, t } from "../lib/reactive/i18n.ts";
import {
  effectivePinnedAgentFilter,
  pinnedAgentIds,
  setPinnedAgentFilter,
  sidebarAllPinnedSessionRows,
} from "./app-sidebar-pinned-agent-filter.ts";
import type { SidebarSessionListHost } from "./app-sidebar-session-render-types.ts";

registerEnglishCatalog(registerSidebarPinsEnglish);

export function PinnedAgentFilter(props: { host: SidebarSessionListHost }) {
  const rows = createMemo(() =>
    sidebarAllPinnedSessionRows(props.host.reconciledSidebarZone(), (key) =>
      props.host.sessionDataContext?.sessions.archiveVisibility(key),
    ),
  );
  const agents = createMemo(() => pinnedAgentIds(rows()));
  const current = createMemo(() => effectivePinnedAgentFilter(rows()) ?? "");
  const label = (agentId: string) => {
    const agent = props.host.sessionDataContext?.agents.state.agentsList?.agents.find(
      (entry) => entry.id === agentId,
    );
    return agent ? normalizeAgentLabel(agent) : agentId;
  };
  return (
    <Show when={agents().length > 1}>
      <select
        class="sidebar-pinned-agent-filter"
        data-pinned-agent-filter=""
        aria-label={t("chat.sidebar.pinnedAgentFilter")}
        title={t("chat.sidebar.pinnedAgentFilter")}
        value={current()}
        onClick={(event: MouseEvent) => event.stopPropagation()}
        onChange={(event: Event) =>
          setPinnedAgentFilter((event.currentTarget as HTMLSelectElement).value || null)
        }
      >
        <option value="" selected={current() === ""}>
          {t("chat.sidebar.pinnedAgentAll")}
        </option>
        <For each={agents()}>
          {(agentId) => (
            <option value={agentId} selected={current() === agentId}>
              {label(agentId)}
            </option>
          )}
        </For>
      </select>
    </Show>
  );
}
