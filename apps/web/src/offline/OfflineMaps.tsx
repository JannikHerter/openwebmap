import { useEffect, useRef, useState } from "react";
import { formatDistance } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { useStored } from "../lib/storage.ts";
import { useMap } from "../map/MapView.tsx";
import { reverseGeocode } from "../search/photon.ts";
import { Icon } from "../ui/Icon.tsx";
import {
  type AreaPlan,
  areasKey,
  type Bbox,
  deleteArea,
  estimateBytes,
  type OfflineArea,
  planArea,
  saveArea,
} from "./offline.ts";

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 100 * 1024 * 1024 ? 1 : 0)} MB`;
}

function widthOf(bbox: Bbox): number {
  const mid = (bbox[1] + bbox[3]) / 2;
  return (bbox[2] - bbox[0]) * 111_320 * Math.cos((mid * Math.PI) / 180);
}

/** The current view as a saved area, for reading the map without a connection. */
export function OfflineMaps() {
  const map = useMap();
  const [areas] = useStored<OfflineArea[]>(areasKey, []);
  const [view, setView] = useState<{ bbox: Bbox; plan: AreaPlan }>();
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const [failed, setFailed] = useState(false);
  const download = useRef<AbortController | undefined>(undefined);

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

  useEffect(() => () => download.current?.abort(), []);

  if (!("caches" in window) || !("serviceWorker" in navigator)) return null;

  const save = async () => {
    if (!view) return;
    const controller = new AbortController();
    download.current = controller;
    setFailed(false);
    setProgress({ done: 0, total: view.plan.tiles });
    try {
      // storage quota: ask the browser not to evict saved maps first
      await navigator.storage?.persist?.().catch(() => false);
      const center: [number, number] = [
        (view.bbox[0] + view.bbox[2]) / 2,
        (view.bbox[1] + view.bbox[3]) / 2,
      ];
      const place = await reverseGeocode(center).catch(() => undefined);
      const name =
        place?.address || place?.name || `${center[1].toFixed(3)}, ${center[0].toFixed(3)}`;
      await saveArea(
        name,
        view.bbox,
        view.plan,
        (done, total) => setProgress({ done, total }),
        controller.signal,
      );
    } catch (error) {
      if ((error as Error).name !== "AbortError") setFailed(true);
    } finally {
      setProgress(undefined);
    }
  };

  return (
    <fieldset className="offline-maps">
      <legend>{t("offlineMaps")}</legend>
      <p className="dialog-note">{t("offlineHint")}</p>
      {progress ? (
        <div className="offline-progress">
          <progress aria-label={t("offlineSaving")} max={progress.total} value={progress.done} />
          <span className="muted">
            {progress.done} / {progress.total}
          </span>
          <button type="button" className="link-button" onClick={() => download.current?.abort()}>
            {t("cancel")}
          </button>
        </div>
      ) : (
        <button type="button" className="action" disabled={!view} onClick={() => void save()}>
          <Icon name="download" size={16} />
          <span>
            {t("offlineSaveView")}
            {view ? ` (~${formatBytes(estimateBytes(view.plan))})` : ""}
          </span>
        </button>
      )}
      {failed ? <p className="status error">{t("offlineFailed")}</p> : null}
      {areas.length ? (
        <ul className="offline-areas">
          {areas.map((area) => (
            <li key={area.id}>
              <span>
                <span className="result-name">{area.name}</span>
                <span className="result-address">
                  {formatDistance(widthOf(area.bbox))} · {formatBytes(area.bytes)}
                </span>
              </span>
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
    </fieldset>
  );
}

/** Says what still works when the connection is gone. */
export function OfflineNotice() {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  if (online) return null;
  return (
    <div className="offline-notice" role="status">
      {t("offlineNotice")}
    </div>
  );
}
