import type { TranslationMap } from "../lib/types.ts";
import { en } from "./en.ts";

// Fork: the agent filter in the sidebar's Pinned header.
const catalog = {
  chat: {
    sidebar: {
      pinnedAgentFilter: "Show pins of",
      pinnedAgentAll: "All agents",
    },
  },
} satisfies TranslationMap;

export const registerSidebarPinsEnglish = Object.assign(
  () => {
    const chat = en.chat as Record<string, unknown>;
    chat.sidebar = Object.assign({}, chat.sidebar, catalog.chat.sidebar);
  },
  { catalog },
);
