import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { locale, t } from "../lib/i18n.ts";
import { lazyNamed } from "../lib/lazy.ts";
import { useStored, writeStored } from "../lib/storage.ts";
import { useMap } from "../map/MapView.tsx";
import { reverseGeocode } from "../search/photon.ts";
import { Icon } from "../ui/Icon.tsx";
import {
  cancelDownload,
  canDownload,
  currentDownload,
  downloadNetwork,
  startDownload,
  subscribeDownload,
  subscribeNetwork,
  wifiOnlyKey,
} from "./downloads.ts";
import {
  type AreaPlan,
  areasKey,
  type Bbox,
  deleteArea,
  estimateBytes,
  type OfflineArea,
  planArea,
  renameArea,
} from "./offline.ts";
import { showsSavedMap, subscribeSavedMap } from "./savedMap.ts";
import { removeLeftovers, updateNetwork, updatesKey, watchUpdates } from "./updates.ts";

const CoverageDialog = lazyNamed(() => import("./CoverageDialog.tsx"), "CoverageDialog");

function formatBytes(bytes: number): string {
  const number = (n: number, digits: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(n);
  if (bytes < 1024 * 1024) return `${number(Math.max(1, Math.round(bytes / 1024)), 0)} KB`;
  return `${number(bytes / (1024 * 1024), bytes < 100 * 1024 * 1024 ? 1 : 0)} MB`;
}

function widthOf(bbox: Bbox): number {
  const mid = (bbox[1] + bbox[3]) / 2;
  return (bbox[2] - bbox[0]) * 111_320 * Math.cos((mid * Math.PI) / 180);
}

function supportsUpdates() {
  return (
    "caches" in window &&
    "serviceWorker" in navigator &&
    !!navigator.locks &&
    !!navigator.storage?.estimate
  );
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

/** The current view as a saved area, for reading the map without a connection. */
export function OfflineMaps() {
  const { formatDistance } = useDistances();
  const map = useMap();
  const [areas] = useStored<OfflineArea[]>(areasKey, []);
  const [previewId, setPreviewId] = useState<string>();
  const preview = areas.find((area) => area.id === previewId);
  const [view, setView] = useState<{ bbox: Bbox; plan: AreaPlan }>();
  const download = useSyncExternalStore(subscribeDownload, currentDownload);
  const progress = download && !download.failed ? download : undefined;
  const finishing = progress && progress.done === progress.total;
  const network = useSyncExternalStore(subscribeNetwork, downloadNetwork);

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

  if (!("caches" in window) || !("serviceWorker" in navigator)) return null;

  const save = async () => {
    if (!view) return;
    const center: [number, number] = [
      (view.bbox[0] + view.bbox[2]) / 2,
      (view.bbox[1] + view.bbox[3]) / 2,
    ];
    const name = async (signal: AbortSignal) => {
      const place = await reverseGeocode(center, signal).catch(() => undefined);
      return place?.address || place?.name || `${center[1].toFixed(3)}, ${center[0].toFixed(3)}`;
    };
    await startDownload(name, view.bbox, view.plan);
  };

  return (
    <fieldset className="settings-group offline-maps">
      <legend>{t("offlineMaps")}</legend>
      <p className="dialog-note">{t("offlineHint")}</p>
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
          <button type="button" className="link-button" onClick={cancelDownload}>
            {t("cancel")}
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="action"
          disabled={!view || !canDownload(network)}
          onClick={() => void save()}
        >
          <Icon name="download" size={16} />
          <span>
            {t("offlineSaveView")}
            {view ? ` (~${formatBytes(estimateBytes(view.plan))})` : ""}
          </span>
        </button>
      )}
      {download?.failed ? (
        <p className="status error" role="alert">
          {t(download.failed === "network" ? "offlineWifiStopped" : "offlineFailed")}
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
                    {formatDistance(widthOf(area.bbox))} · {formatBytes(area.bytes)}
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

/** Says what still works when the connection is gone. */
export function OfflineNotice() {
  const [updates] = useStored<false | "fixed" | "unknown">(updatesKey, false);
  const [areas] = useStored<OfflineArea[]>(areasKey, []);
  // not which areas: a running update goes on when one is saved or deleted
  const updating = !!updates && areas.length > 0;
  useEffect(() => {
    if (!supportsUpdates()) return;
    void removeLeftovers();
    return updating ? watchUpdates() : undefined;
  }, [updating]);
  const [online, setOnline] = useState(() => navigator.onLine);
  const saved = useSyncExternalStore(subscribeSavedMap, showsSavedMap);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  if (online && !saved) return null;
  return (
    <div className="offline-notice" role="status">
      {t(online ? "savedMapNotice" : "offlineNotice")}
    </div>
  );
}
