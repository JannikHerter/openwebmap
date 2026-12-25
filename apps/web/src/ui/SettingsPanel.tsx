import { useEffect, useRef, useState } from "react";
import { changePinned, usePinned } from "../directions/PinnedRoutes.tsx";
import { mergePins, readPins } from "../directions/pins.ts";
import { useDistances, useSetDistanceUnits } from "../lib/DistanceSettings.tsx";
import { download, mergePlaces, parsePlaces, toGPX } from "../lib/exchange.ts";
import { withTimeout } from "../lib/http.ts";
import {
  LANGUAGES,
  type LanguageId,
  languagePreference,
  type MessageKey,
  setLanguagePreference,
  speechLanguage,
  t,
  tn,
  tSpeech,
} from "../lib/i18n.ts";
import { legalPage } from "../lib/legal.ts";
import { useStored } from "../lib/storage.ts";
import { type ThemeChoice, useTheme } from "../lib/theme.ts";
import { MAX_QR_LENGTH, transferLink } from "../lib/transfer.ts";
import { LiveShare } from "../live/LiveShare.tsx";
import { type MapDetail, useMapDetail, usesSoftwareRendering } from "../map/renderer.ts";
import { speak, useVoice, useVoiceMode, voiceId, voiceModes } from "../nav/voice.ts";
import { OfflineMaps } from "../offline/OfflineMaps.tsx";
import { ReviewKeySettings } from "../place/ReviewKeySettings.tsx";
import { downloadBackup } from "../place/SavedNotice.tsx";
import { MAX_SAVED } from "../place/saved.ts";
import { useSaved } from "../place/savedStore.ts";
import {
  changeConnections,
  connectionsIn,
  mergeConnections,
  useConnections,
} from "../transit/connections.ts";
import { Icon } from "./Icon.tsx";
import { QrDialog } from "./QrDialog.tsx";

/** Bigger files are no list of saved places: MAX_SAVED of them with long notes stay below. */
const MAX_IMPORT_BYTES = 20_000_000;

/** Recent searches and backup/transfer of saved places and pinned trips in this browser. */
function DataSettings() {
  const [rememberRecent, setRememberRecent] = useStored("remember-recent", true);
  const [saved, setSaved] = useSaved();
  const pins = usePinned();
  const connections = useConnections();
  const nothing = !saved.length && !pins.length && !connections.length;
  const [message, setMessage] = useState<string | undefined>();
  const [transfer, setTransfer] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const date = new Date().toISOString().slice(0, 10);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    const text = file.size <= MAX_IMPORT_BYTES ? await file.text() : "";
    const imported = parsePlaces(text);
    const trips = readPins(text);
    let pinned = 0;
    const pinsKept =
      !trips.length ||
      changePinned((prev) => {
        const merged = mergePins(prev, trips);
        pinned = merged.changed;
        return merged.pins;
      });
    const rides = connectionsIn(text);
    let added = 0;
    const ridesKept =
      !rides.length ||
      changeConnections((prev) => {
        const merged = mergeConnections(prev, rides);
        added = merged.changed;
        return merged.connections;
      });
    let n = 0;
    let skipped = 0;
    const kept = setSaved((prev) => {
      const merged = mergePlaces(prev, imported);
      // (also those saved already that came with a list)
      n = merged.added + merged.updated;
      skipped = merged.skipped;
      return merged.saved;
    });
    const places = !kept
      ? undefined
      : skipped > 0
        ? t("importFull", { n, skipped, max: MAX_SAVED })
        : n > 0
          ? tn("importedN", n)
          : undefined;
    const routes = !pinsKept
      ? t("routePinFailed")
      : pinned > 0
        ? t("pinnedRoutesN", { n: pinned })
        : undefined;
    const connected = !ridesKept
      ? t("connectionsFailed")
      : added > 0
        ? t("savedConnectionsN", { n: added })
        : undefined;
    // (what couldn't be kept of the places is said on its own)
    setMessage(
      [places, routes, connected].filter(Boolean).join(" ") || (kept ? t("importNone") : undefined),
    );
    if (input.current) input.current.value = "";
  };

  return (
    <fieldset className="settings-group">
      <legend>{t("yourData")}</legend>
      <p className="hint">{t("dataHint")}</p>
      <div className="settings-actions">
        <button type="button" className="link-button" disabled={nothing} onClick={downloadBackup}>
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
        <button
          type="button"
          className="link-button"
          disabled={nothing}
          onClick={() => {
            void transferLink(saved, pins, connections).then((link) => {
              if (!link) setMessage(t("transferTooLong"));
              else if (link.length <= MAX_QR_LENGTH) setTransfer(link);
              else
                navigator.clipboard
                  ?.writeText(link)
                  .then(() => setMessage(t("transferCopied")))
                  .catch(() => setMessage(t("transferTooLong")));
            });
          }}
        >
          {t("transferSend")}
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
      {transfer ? <QrDialog url={transfer} onClose={() => setTransfer(undefined)} /> : null}
      {!saved.length ? <p className="muted">{t("noSavedPlaces")}</p> : null}
      {message ? (
        <p className="status" role="status">
          {message}
        </p>
      ) : null}
      <label className="settings-option">
        <input
          type="checkbox"
          checked={rememberRecent}
          aria-describedby="remember-recent-hint"
          onChange={(e) => setRememberRecent(e.target.checked)}
        />
        <span>{t("rememberRecent")}</span>
      </label>
      <p className="hint" id="remember-recent-hint">
        {t("rememberRecentHint")}
      </p>
    </fieldset>
  );
}

function GuidanceVoice() {
  const { voices, voice, selected, preferred, setPreferred } = useVoice();
  const [failed, setFailed] = useState(false);
  const language = LANGUAGES.find((l) => l.id === speechLanguage)?.name ?? speechLanguage;

  return (
    <fieldset className="settings-group settings-voice">
      <legend>{t("guidanceVoice")}</legend>
      {voice ? (
        <>
          <select
            aria-label={t("guidanceVoice")}
            value={selected ? preferred : ""}
            onChange={(event) => {
              setFailed(false);
              setPreferred(event.target.value);
            }}
          >
            <option value="">{t("voiceAutomatic", { name: voices[0]?.name ?? "" })}</option>
            {voices.map((v) => (
              <option key={voiceId(v)} value={voiceId(v)} dir="auto">
                {v.name} ({v.lang})
              </option>
            ))}
          </select>
          {preferred && !selected ? <p className="hint">{t("voiceFallback")}</p> : null}
          <button
            type="button"
            className="link-button"
            onClick={() => {
              setFailed(false);
              speak(
                tSpeech("voiceSample"),
                { mode: "full", voice },
                { onError: () => setFailed(true) },
              );
            }}
          >
            <Icon name="volume" size={18} />
            {t("voiceTest")}
          </button>
          {failed ? (
            <p role="alert" className="hint">
              {t("voiceFailed")}
            </p>
          ) : null}
        </>
      ) : (
        <p className="hint">{t("voiceInstall", { language })}</p>
      )}
    </fieldset>
  );
}

function AndroidDownload() {
  const [release, setRelease] = useState<{ version: string; url: string } | null>();
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/places/v1/android/release", { signal: withTimeout(controller.signal) })
      .then((res) => (res.ok ? res.json() : null))
      .then((apk) => {
        // Keep the displayed version and the download together, even across a new release.
        const valid =
          typeof apk?.version === "string" &&
          apk.version &&
          apk.url?.startsWith("https://github.com/");
        setRelease(valid ? apk : null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setRelease(null);
      });
    return () => controller.abort();
  }, []);

  return (
    <fieldset className="settings-group settings-android">
      <legend>
        {t("androidApp")} {release && <bdi dir="ltr">{release.version}</bdi>}
      </legend>
      <p className="hint">{t("androidAppHint")}</p>
      {release === undefined ? (
        <button type="button" className="action primary" disabled>
          {t("loading")}
        </button>
      ) : (
        <a className="action primary" href={release?.url ?? "/api/places/v1/android/latest"}>
          {t("androidDownload")}
        </a>
      )}
    </fieldset>
  );
}

/** App settings, stored on this device only (no accounts). */
const details: Array<{ id: MapDetail; label: MessageKey }> = [
  { id: "auto", label: "mapDetailAuto" },
  { id: "full", label: "mapDetailFull" },
  { id: "light", label: "mapDetailLight" },
];

const themes: Array<{ id: ThemeChoice; label: MessageKey }> = [
  { id: "auto", label: "themeAuto" },
  { id: "light", label: "themeLight" },
  { id: "dark", label: "themeDark" },
];

export function SettingsPanel() {
  const current = languagePreference();
  const [detail, setDetail] = useMapDetail();
  const [alwaysShowScale, setAlwaysShowScale] = useStored("always-show-scale", true);
  const [theme, setTheme] = useTheme();
  const [voiceMode, setVoiceMode] = useVoiceMode();
  const [northUp, setNorthUp] = useStored("navigation-north-up", false);
  const { units } = useDistances();
  const setUnits = useSetDistanceUnits();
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
            <span lang={o.id === "auto" ? undefined : o.id} dir="auto">
              {o.name}
            </span>
          </label>
        ))}
      </fieldset>
      <fieldset className="settings-group">
        <legend>{t("distanceUnits")}</legend>
        {(["kilometres", "miles"] as const).map((choice) => (
          <label key={choice} className="settings-option">
            <input
              type="radio"
              name="distance-units"
              value={choice}
              checked={units === choice}
              onChange={() => setUnits(choice)}
            />
            <span>{t(choice)}</span>
          </label>
        ))}
      </fieldset>
      <fieldset className="settings-group">
        <legend>{t("theme")}</legend>
        {themes.map((o) => (
          <label key={o.id} className="settings-option">
            <input
              type="radio"
              name="theme"
              value={o.id}
              checked={theme === o.id}
              onChange={() => setTheme(o.id)}
            />
            <span>{t(o.label)}</span>
          </label>
        ))}
      </fieldset>
      <fieldset className="settings-group">
        <legend>{t("mapDetail")}</legend>
        {details.map((o) => (
          <label key={o.id} className="settings-option">
            <input
              type="radio"
              name="map-detail"
              value={o.id}
              checked={detail === o.id}
              onChange={() => setDetail(o.id)}
            />
            <span>{t(o.label)}</span>
          </label>
        ))}
        {detail === "auto" && usesSoftwareRendering() ? (
          <p className="dialog-note">{t("softwareRendering")}</p>
        ) : null}
      </fieldset>
      <fieldset className="settings-group">
        <legend>{t("mapScale")}</legend>
        {[true, false].map((always) => (
          <label key={String(always)} className="settings-option">
            <input
              type="radio"
              name="map-scale"
              checked={alwaysShowScale === always}
              onChange={() => setAlwaysShowScale(always)}
            />
            <span>{t(always ? "mapScaleAlways" : "mapScaleZoom")}</span>
          </label>
        ))}
      </fieldset>
      <fieldset className="settings-group">
        <legend>{t("voiceGuidance")}</legend>
        {voiceModes.map(({ id, label }) => (
          <label key={id} className="settings-option">
            <input
              type="radio"
              name="voice-mode"
              value={id}
              checked={voiceMode.id === id}
              onChange={() => setVoiceMode(id)}
            />
            <span>{t(label)}</span>
          </label>
        ))}
      </fieldset>
      <GuidanceVoice />
      <fieldset className="settings-group">
        <legend>{t("navigation")}</legend>
        <label className="settings-option">
          <input
            type="checkbox"
            checked={northUp}
            onChange={(event) => setNorthUp(event.target.checked)}
          />
          <span>{t("navigationNorthUp")}</span>
        </label>
      </fieldset>
      <fieldset className="settings-group settings-live">
        <legend>{t("liveShare")}</legend>
        <LiveShare />
      </fieldset>
      <OfflineMaps />
      <DataSettings />
      <ReviewKeySettings />
      <AndroidDownload />
      <nav className="settings-about" aria-label={t("about")}>
        {/* static pages of the gateway (apps/web/public), in the UI language */}
        <a href={legalPage("legal-notice")}>{t("legalNotice")}</a>
        <a href={legalPage("privacy")}>{t("privacyPolicy")}</a>
        <a href="https://github.com/JannikHerter/openwebmap" target="_blank" rel="noopener">
          {t("sourceCode")}
        </a>
        {/* the libraries in the bundle and their licences, written by the build (third-party-licenses.ts) */}
        <a href="/third-party-licenses.txt">{t("openSourceLicenses")}</a>
      </nav>
    </section>
  );
}
