import { createEffect, createSignal } from "solid-js";
import { SettingsRow } from "../../components/solid/settings-ui.tsx";
import { t } from "../../lib/reactive/i18n.ts";
import type { ConfigProps } from "./view-types.ts";

// Fork (F113): set the chat-upload size limit (OPENCLAW_CHAT_UPLOAD_MAX_MB) from the config page.
// Empty or 0 means no limit — only the Gateway's free disk space bounds a file. The value applies on
// the next upload without a restart; the current value may be hidden (redacted) in the snapshot, so the
// field seeds from it when present and otherwise starts empty.
export function ChatUploadLimitSettings(props: { config: ConfigProps }) {
  const [draft, setDraft] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  createEffect(
    () => props.config.chatUploadMaxMb,
    (mb) => {
      setDraft(mb === null || mb === undefined ? "" : String(mb));
    },
  );
  const disabled = () => props.config.chatUploadLimitDisabled === true || saving();
  const commit = () => {
    const raw = draft().trim();
    const parsed = raw === "" ? null : Number(raw);
    const next = parsed !== null && Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : null;
    if (next === (props.config.chatUploadMaxMb ?? null)) {
      return;
    }
    const pending = props.config.setChatUploadMaxMb?.(next);
    if (!pending) {
      return;
    }
    setSaving(true);
    void Promise.resolve(pending).finally(() => setSaving(false));
  };
  return (
    <>
      <div class="settings-section__header settings-section__header--subsection">
        <h3 class="settings-section__heading">{t("configView.chatUploadLimit.title")}</h3>
      </div>
      <p class="settings-section__desc">{t("configView.chatUploadLimit.hint")}</p>
      <div class="settings-group">
        <SettingsRow
          title={t("configView.chatUploadLimit.label")}
          description={t("configView.chatUploadLimit.labelHint")}
          control={
            <input
              type="number"
              min="0"
              step="1"
              inputmode="numeric"
              disabled={disabled()}
              value={draft()}
              placeholder={t("configView.chatUploadLimit.placeholder")}
              onInput={(event) => setDraft(event.currentTarget.value)}
              onChange={commit}
              onBlur={commit}
            />
          }
        />
      </div>
    </>
  );
}
