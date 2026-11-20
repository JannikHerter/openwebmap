import {
  LANGUAGES,
  type LanguageId,
  languagePreference,
  setLanguagePreference,
  t,
} from "../lib/i18n.ts";

/** App settings, stored on this device only (no accounts). */
export function SettingsPanel() {
  const current = languagePreference();
  const options: Array<{ id: LanguageId | "auto"; name: string }> = [
    { id: "auto", name: t("languageAuto") },
    ...LANGUAGES,
  ];
  return (
    <section className="settings-panel">
      <h2>{t("settings")}</h2>
      <fieldset className="settings-group">
        <legend>{t("language")}</legend>
        {options.map((o) => (
          <label key={o.id} className="settings-option">
            <input
              type="radio"
              name="language"
              value={o.id}
              checked={current === o.id}
              onChange={() => setLanguagePreference(o.id)}
            />
            <span lang={o.id === "auto" ? undefined : o.id}>{o.name}</span>
          </label>
        ))}
      </fieldset>
    </section>
  );
}
