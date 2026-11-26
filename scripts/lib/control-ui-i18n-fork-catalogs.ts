import type { TranslationMap } from "../../ui/src/i18n/lib/types.ts";
import { registerChatSessionEnglish } from "../../ui/src/i18n/locales/en-chat-session.ts";
// Fork: English-only catalogs of fork features. The Control UI registers each on first use (it
// writes its keys into the English catalog at runtime) and keeps them out of the translated source
// catalog, so locales do not drift. `t()` calls still reference their keys, so the referenced-key
// check reads them from here; a new fork catalog belongs in this list. Fork keys added to an upstream
// catalog that the source composition replaces (chat.workspaceFiles comes from the optional chat
// catalog) are listed here too.
import { registerClaudeCliLoginEnglish } from "../../ui/src/i18n/locales/en-claude-cli-login.ts";
import { registerClaudeComposerEnglish } from "../../ui/src/i18n/locales/en-claude-composer.ts";
import { registerClaudeUsageEnglish } from "../../ui/src/i18n/locales/en-claude-usage.ts";
import { registerGatewayMaintenanceEnglish } from "../../ui/src/i18n/locales/en-gateway-maintenance.ts";
import { registerGatewayRestartEnglish } from "../../ui/src/i18n/locales/en-gateway-restart.ts";
import { registerSidebarPinsEnglish } from "../../ui/src/i18n/locales/en-sidebar-pins.ts";

export const CONTROL_UI_FORK_ENGLISH_ONLY_CATALOGS: ReadonlyMap<string, TranslationMap> = new Map<
  string,
  TranslationMap
>([
  ["en-claude-cli-login.ts", registerClaudeCliLoginEnglish.catalog],
  ["en-claude-composer.ts", registerClaudeComposerEnglish.catalog],
  ["en-claude-usage.ts", registerClaudeUsageEnglish.catalog],
  ["en-gateway-maintenance.ts", registerGatewayMaintenanceEnglish.catalog],
  ["en-gateway-restart.ts", registerGatewayRestartEnglish.catalog],
  ["en-sidebar-pins.ts", registerSidebarPinsEnglish.catalog],
  [
    "en-chat-session.ts",
    {
      chat: {
        workspaceFiles: {
          browseRoot: registerChatSessionEnglish.catalog.chat.workspaceFiles.browseRoot,
          outsideRoots: registerChatSessionEnglish.catalog.chat.workspaceFiles.outsideRoots,
        },
      },
    },
  ],
]);
