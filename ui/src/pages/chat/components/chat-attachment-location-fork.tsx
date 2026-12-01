// Fork (F111): "Open file location" of an attachment. The Gateway finds the file under the policy its
// bytes are read with and opens the folder on its own host; the browser names no path of its own.
import { Show } from "solid-js";
import type { AssistantMediaContext } from "../../../app/assistant-media.ts";
import { fetchControlUiResource } from "../../../app/browser-http.ts";
import { Icon } from "../../../components/solid/icon.tsx";
import { registerFilePreviewEnglish } from "../../../i18n/locales/en-file-preview.ts";
import { formatUiError } from "../../../lib/format-error.ts";
import { t } from "../../../lib/reactive/i18n.ts";
import { showToast } from "../../../lib/toast.ts";
import { buildChatMediaFetchHeaders } from "./chat-media-playback.ts";
import {
  buildAssistantAttachmentUrl,
  isLocalAssistantAttachmentSource,
} from "./chat-message-local-media.ts";

registerFilePreviewEnglish();

export type AttachmentLocation = () => Promise<void>;

type LocationContext = AssistantMediaContext & {
  authToken?: string | null;
  resourceBasePath?: string;
};

/** Undefined for an attachment that is not a file on the Gateway host. */
export function attachmentLocation(
  source: string | undefined,
  context: LocationContext,
): AttachmentLocation | undefined {
  if (!source || !isLocalAssistantAttachmentSource(source)) {
    return undefined;
  }
  return async () => {
    const url = buildAssistantAttachmentUrl(source, context.resourceBasePath, null, context);
    const headers = buildChatMediaFetchHeaders(context.authToken);
    headers.set("Accept", "application/json");
    const response = await fetchControlUiResource(`${url}&meta=1&reveal=1`, {
      method: "POST",
      headers,
      credentials: "same-origin",
    });
    if (!response.ok) {
      const reply = (await response.json().catch(() => null)) as { error?: unknown } | null;
      throw new Error(
        typeof reply?.error === "string" ? reply.error : t("chat.detailPanel.locationUnavailable"),
      );
    }
  };
}

export function AttachmentLocationButton(props: { location?: AttachmentLocation; class: string }) {
  const open = () =>
    void props.location?.().catch((error: unknown) =>
      showToast({
        message: t("chat.detailPanel.locationFailed", { error: formatUiError(error) }),
        placement: "top-center",
        severity: "error",
      }),
    );
  return (
    <Show when={props.location}>
      <button
        type="button"
        class={props.class}
        aria-label={t("chat.detailPanel.openLocation")}
        title={t("chat.detailPanel.openLocation")}
        onClick={(event) => {
          event.stopPropagation();
          open();
        }}
      >
        <Icon name="folder" />
      </button>
    </Show>
  );
}
