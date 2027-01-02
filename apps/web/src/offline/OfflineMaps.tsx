import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { locale, t } from "../lib/i18n.ts";
import { lazyNamed } from "../lib/lazy.ts";
import { useStored, writeStored } from "../lib/storage.ts";
import { useMap } from "../map/MapView.tsx";
import { Icon } from "../ui/Icon.tsx";
import {
  cancelDownload,
  canDownload,
  currentDownload,
  downloadNetwork,
  subscribeDownload,
  subscribeNetwork,
  wifiOnlyKey,
} from "./downloads.ts";
import { deleteArea, planArea, renameArea } from "./manageAreas.ts";
import {
  AREA_ASSET_BYTES,
  type AreaPlan,
  AVERAGE_TILE_BYTES,
  areasKey,
  type Bbox,
  type OfflineArea,
  unfinishedKey,
} from "./offline.ts";
import {
  discardUnfinished,
  goOn,
  startDownload,
  type Unfinished,
  watchUnfinished,
} from "./unfinished.ts";
import { supportsUpdates, updateNetwork, updatesKey } from "./updates.ts";

const CoverageDialog = lazyNamed(() => import("./CoverageDialog.tsx"), "CoverageDialog");

function formatBytes(bytes: number): string {
  const number = (n: number, digits: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(n);
  if (bytes < 1024 * 1024) return `${number(Math.max(1, Math.round(bytes / 1024)), 0)} KB`;
  return `${number(bytes / (1024 * 1024), bytes < 100 * 1024 * 1024 ? 1 : 0)} MB`;
}

function formatAreaSize(tileBytes: number): string {
  return `~${formatBytes(tileBytes + AREA_ASSET_BYTES)}`;
}

function widthOf(bbox: Bbox): number {
  const mid = (bbox[1] + bbox[3]) / 2;
  return (bbox[2] - bbox[0]) * 111_320 * Math.cos((mid * Math.PI) / 180);
}

function MapUpdates() {
  const [updates, setUpdates] = useStored<false | "fixed" | "unknown">(updatesKey, false);
  const unknown = updates === "unknown" || updateNetwork() === "unknown";
  return (
    <>
      <label className="settings-option">
        <input
          type="checkbox"
          checked={!!updates}
          aria-describedby="map-updates-hint"
          onChange={(event) =>
            setUpdates(event.target.checked ? (unknown ? "unknown" : "fixed") : false)
          }
        />
        {t("offlineAutoUpdate")}
      </label>
      <p className="dialog-note" id="map-updates-hint">
        {t("offlineUpdateHint")} {unknown && t("offlineUnknownNetwork")}
      </p>
    </>
  );
}

const supported = () => "caches" in window && "serviceWorker" in navigator;

const FAILURES = {
  save: "offlineFailed",
  network: "offlinePaused",
  interrupted: "offlineInterrupted",
} as const;

/** The current view as a saved area, for reading the map without a connection. */
export function OfflineMaps() {
  const { formatDistance } = useDistances();
  const map = useMap();
  const [areas] = useStored<OfflineArea[]>(areasKey, []);
  const [previewId, setPreviewId] = useState<string>();
  const preview = areas.find((area) => area.id === previewId);
  const [view, setView] = useState<{ bbox: Bbox; plan: AreaPlan }>();
  const download = useSyncExternalStore(subscribeDownload, currentDownload);
  const [unfinished] = useStored<Unfinished | null>(unfinishedKey, null);
  const running = download && !download.failed;
  // a paused one: what it has, and what is missing
  const progress = running ? download : unfinished && { ...unfinished, total: unfinished.tiles };
  const finishing = running && download.done === download.total;
  const network = useSyncExternalStore(subscribeNetwork, downloadNetwork);

  useEffect(() => {
    if (supported()) watchUnfinished();
  }, []);

  useEffect(() => {
    if (!map) return;
    const update = () => {
      const b = map.getBounds();
      const bbox: Bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
      setView({ bbox, plan: planArea(bbox, map.getZoom()) });
    };
    update();
    map.on("moveend", update);
    return () => {
      map.off("moveend", update);
    };
  }, [map]);

  if (!supported()) return null;

  return (
    <fieldset className="settings-group offline-maps">
      <legend>{t("offlineMaps")}</legend>
      <p className="dialog-note">
        {t("offlineHint")} {t("offlineStorage")}
      </p>
      <label className="settings-option">
        <input
          type="checkbox"
          checked={network !== "any"}
          onChange={(event) => writeStored(wifiOnlyKey, event.target.checked)}
          aria-describedby="offline-network"
        />
        {t("offlineWifiOnly")}
      </label>
      <p className="dialog-note" id="offline-network" aria-live="polite">
        {network === "unknown"
          ? t("offlineWifiUnknown")
          : network === "blocked"
            ? t("offlineWifiRequired")
            : network === "wifi"
              ? t("offlineWifiHotspot")
              : t("offlineAnyNetwork")}
      </p>
      {progress ? (
        <div className="offline-progress">
          <progress
            aria-label={t("offlineSaving")}
            max={progress.total}
            value={finishing ? undefined : progress.done}
          />
          <span className="muted">
            {finishing ? t("offlineSaving") : `${progress.done} / ${progress.total}`}
          </span>
          {running ? null : (
            <button
              type="button"
              className="link-button"
              disabled={!canDownload(network)}
              onClick={() => void goOn(true)}
            >
              {t("offlineContinue")}
            </button>
          )}
          <button
            type="button"
            className="link-button"
            onClick={running ? cancelDownload : () => void discardUnfinished()}
          >
            {t("cancel")}
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="action"
          disabled={!view || !canDownload(network)}
          onClick={() => view && void startDownload(view.bbox, view.plan)}
        >
          <Icon name="download" size={16} />
          <span>
            {t("offlineSaveView")}
            {view ? ` (${formatAreaSize(view.plan.tiles * AVERAGE_TILE_BYTES)})` : ""}
          </span>
        </button>
      )}
      {download?.failed === "save" ||
      (unfinished && download?.failed && download.failed !== "closed") ? (
        <p className="status error" role="alert">
          {t(FAILURES[download.failed])}
        </p>
      ) : null}
      {unfinished ? (
        <p className="dialog-note">
          {running ? null : (
            <>
              {unfinished.name ? <bdi>{unfinished.name}. </bdi> : null}
              {t("offlineMissing", {
                size: formatBytes((unfinished.tiles - unfinished.done) * AVERAGE_TILE_BYTES),
              })}{" "}
            </>
          )}
          {t("offlineGoesOn")}
        </p>
      ) : null}
      {areas.length ? (
        <ul className="offline-areas">
          {areas.map((area) => (
            <li key={area.id}>
              <button
                type="button"
                className="offline-show"
                aria-label={t("offlineShow", { name: area.name })}
                aria-haspopup="dialog"
                onClick={() => setPreviewId(area.id)}
              >
                <span>
                  <span className="result-name">
                    <bdi>{area.name}</bdi>
                  </span>
                  <span className="result-address">
                    {formatDistance(widthOf(area.bbox))} · {formatAreaSize(area.bytes)}
                  </span>
                </span>
                <Icon name="chevron-right" size={18} />
              </button>
              <RenameArea area={area} />
              <button
                type="button"
                className="icon-button small"
                aria-label={t("offlineDelete", { name: area.name })}
                title={t("offlineDelete", { name: area.name })}
                onClick={() => void deleteArea(area.id)}
              >
                <Icon name="close" size={16} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {supportsUpdates() && <MapUpdates />}
      {preview ? (
        <CoverageDialog
          // an update that finishes while this is open removes the tiles it was reading
          key={preview.cacheId}
          area={preview}
          onClose={() => setPreviewId(undefined)}
        />
      ) : null}
    </fieldset>
  );
}

function RenameArea({ area }: { area: OfflineArea }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [failed, setFailed] = useState(false);
  const title = t("offlineRename", { name: area.name });
  return (
    <>
      <button
        type="button"
        className="icon-button small"
        aria-label={title}
        title={title}
        onClick={() => {
          if (!input.current) return;
          input.current.value = area.name;
          setFailed(false);
          dialog.current?.showModal();
          input.current.select();
        }}
      >
        <Icon name="edit" size={16} />
      </button>
      <dialog ref={dialog} className="report-dialog" aria-label={title}>
        <form
          method="dialog"
          onSubmit={(event) => {
            if (!renameArea(area.id, input.current?.value ?? "")) {
              event.preventDefault();
              setFailed(true);
            }
          }}
        >
          <label className="report-text">
            {t("offlineName")}
            <input ref={input} type="text" dir="auto" maxLength={80} autoComplete="off" />
          </label>
          <p className="dialog-note">
            {t("offlineNameHint", { name: area.originalName ?? area.name })}
          </p>
          {failed ? (
            <p role="alert" className="status error">
              {t("offlineFailed")}
            </p>
          ) : null}
          <div className="report-actions">
            <button type="button" className="link-button" onClick={() => dialog.current?.close()}>
              {t("cancel")}
            </button>
            <button type="submit" className="action primary">
              {t("save")}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
