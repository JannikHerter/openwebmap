import { type MessageKey, t } from "../lib/i18n.ts";
import { type ModelConsent, useModelConsent } from "./consent.ts";
import { useAskStatus } from "./status.ts";

const CHOICES: { id: ModelConsent; label: MessageKey }[] = [
  { id: "ask", label: "askSettingEach" },
  { id: "always", label: "askSettingAlways" },
  { id: "never", label: "askSettingNever" },
];

/** Whether questions may go to the language model. Only where the server has one, or had. */
export function AskSettings() {
  const status = useAskStatus(true);
  const [consent, setConsent] = useModelConsent();
  if (!status || (!status.model && consent === "ask")) return null;
  return (
    <fieldset className="settings-group">
      <legend>{t("askTheMap")}</legend>
      <p className="hint">{t("askSettingHint")}</p>
      {CHOICES.map(({ id, label }) => (
        <label key={id} className="settings-option">
          <input
            type="radio"
            name="ask-model"
            value={id}
            checked={consent === id}
            onChange={() => setConsent(id)}
          />
          <span>{t(label)}</span>
        </label>
      ))}
    </fieldset>
  );
}
