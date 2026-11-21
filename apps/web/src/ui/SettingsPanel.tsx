import { useRef, useState } from "react";
import { download, mergePlaces, parsePlaces, toGeoJSON, toGPX } from "../lib/exchange.ts";
import {
  LANGUAGES,
  type LanguageId,
  languagePreference,
  setLanguagePreference,
  t,
} from "../lib/i18n.ts";
import { useStored } from "../lib/storage.ts";
import { usesSoftwareRendering } from "../map/renderer.ts";
import type { Place } from "../search/photon.ts";

/** Backup/transfer of saved places as files (there is no account to sync them). */
function DataSettings() {
  const [saved, setSaved] = useStored<Place[]>("saved", []);
  const [message, setMessage] = useState<string | undefined>();
  const input = useRef<HTMLInputElement>(null);
  const date = new Date().toISOString().slice(0, 10);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    // a few MB at most; anything bigger is not a list of saved places
    const text = file.size < 10_000_000 ? await file.text() : "";
    const merged = mergePlaces(saved, parsePlaces(text));
    const added = merged.length - saved.length;
    if (added > 0) setSaved(merged);
    setMessage(added > 0 ? t("importedN", { n: added }) : t("importNone"));
    if (input.current) input.current.value = "";
  };

  return (
    <fieldset className="settings-group">
      <legend>{t("yourData")}</legend>
      <p className="hint">{t("dataHint")}</p>
      <div className="settings-actions">
        <button
          type="button"
          className="link-button"
          disabled={!saved.length}
          onClick={() =>
            download(`openwebmap-places-${date}.geojson`, toGeoJSON(saved), "application/geo+json")
          }
        >
          {t("exportGeoJSON")}
        </button>
        <button
          type="button"
          className="link-button"
          disabled={!saved.length}
          onClick={() =>
            download(`openwebmap-places-${date}.gpx`, toGPX(saved), "application/gpx+xml")
          }
        >
          {t("exportGPX")}
        </button>
        <label className="link-button file-button">
          {t("importPlaces")}
          <input
            ref={input}
            type="file"
            accept=".geojson,.json,.gpx,.kml,application/geo+json,application/gpx+xml,application/vnd.google-earth.kml+xml"
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
        </label>
      </div>
      {!saved.length ? <p className="muted">{t("noSavedPlaces")}</p> : null}
      {message ? (
        <p className="status" role="status">
          {message}
        </p>
      ) : null}
    </fieldset>
  );
}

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
      <DataSettings />
      {usesSoftwareRendering() ? <p className="dialog-note">{t("softwareRendering")}</p> : null}
    </section>
  );
}
