import { useRef, useState } from "react";
import { download } from "../lib/exchange.ts";
import { type MessageKey, t } from "../lib/i18n.ts";
import { ConfirmDialog } from "../ui/ConfirmDialog.tsx";
import { addKeys, keyBackup, parseKeys, useOwnKeys } from "./reviewKeys.ts";

/**
 * Settings → "Your reviews": the key that signs them, as a file. Not in the export of the saved
 * places: people pass that one on, and whoever has the key can write and delete as its owner.
 */
export function ReviewKeySettings() {
  const own = useOwnKeys();
  const [asking, setAsking] = useState(false);
  const [message, setMessage] = useState<MessageKey>();
  const input = useRef<HTMLInputElement>(null);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    const keys = file.size < 100_000 ? await parseKeys(await file.text()) : [];
    setMessage(
      !keys.length ? "reviewKeyInvalid" : addKeys(keys) ? "reviewKeyRestored" : "reviewKeyNotKept",
    );
    if (input.current) input.current.value = "";
  };

  return (
    <fieldset className="settings-group">
      <legend>{t("yourReviews")}</legend>
      <p className="hint">{t("reviewKeyHint")}</p>
      <div className="settings-actions">
        <button
          type="button"
          className="link-button"
          disabled={!own.size}
          onClick={() => setAsking(true)}
        >
          {t("reviewKeyBackUp")}
        </button>
        <label className="link-button file-button">
          {t("reviewKeyRestore")}
          <input
            ref={input}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
        </label>
      </div>
      {message ? (
        <p className="status" role="status">
          {t(message)}
        </p>
      ) : null}
      {asking ? (
        <ConfirmDialog
          title={t("reviewKeyBackUp")}
          text={t("reviewKeyWarning")}
          action={t("reviewKeySave")}
          run={() => {
            const date = new Date().toISOString().slice(0, 10);
            const file = keyBackup();
            if (file) download(`openwebmap-review-key-${date}.json`, file, "application/json");
          }}
          onClose={() => setAsking(false)}
        />
      ) : null}
    </fieldset>
  );
}
