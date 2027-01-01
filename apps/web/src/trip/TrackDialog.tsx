import { useEffect, useMemo, useRef, useState } from "react";
import type { StreetMode } from "../directions/travelOptions.ts";
import { type GpxTrack, MAX_TRACK_M } from "../importer/gpx.ts";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { type LngLat, lineLength } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { useAppState, useDispatch } from "../state.tsx";
import "./trackDialog.css";

export const pin = (lngLat: LngLat, name: string): Place => ({
  id: `pin:${lngLat[0].toFixed(6)},${lngLat[1].toFixed(6)}`,
  name,
  lngLat,
  isPin: true,
});

export function useFollowTrack() {
  const dispatch = useDispatch();
  return ({ points: track }: GpxTrack, mode?: StreetMode) => {
    const first = track[0];
    const last = track.at(-1);
    if (!first || !last) return;
    if (mode) {
      dispatch({ type: "openDirections" });
      dispatch({ type: "setMode", mode });
    }
    dispatch({
      type: "setTrack",
      track,
      waypoints: [pin(first, t("trackStart")), pin(last, t("trackEnd"))],
    });
  };
}

/** Draw the original file locally. Only an explicit request for directions uses map matching. */
export function TrackPreview({ tracks }: { tracks: GpxTrack[] }) {
  const { formatDistance } = useDistances();
  const [routing, setRouting] = useState(false);
  const dispatch = useDispatch();
  const length = useMemo(
    () => tracks.flatMap((t) => t.segments).reduce((sum, line) => sum + lineLength(line), 0),
    [tracks],
  );
  return (
    <section className="directions" aria-label={t("trackOriginal")}>
      <h3>
        {t("trackOriginal")} · {formatDistance(length)}
      </h3>
      <p className="hint">{t("trackOriginalHint")}</p>
      <div className="trip-row">
        {tracks.some((t) => t.distanceM <= MAX_TRACK_M) ? (
          <button type="button" className="action" onClick={() => setRouting(true)}>
            {t("directions")}
          </button>
        ) : null}
        <button type="button" className="link-button" onClick={() => dispatch({ type: "home" })}>
          {t("close")}
        </button>
      </div>
      {routing ? (
        <TrackDialog tracks={tracks} fromSettings onClose={() => setRouting(false)} />
      ) : null}
    </section>
  );
}

/** Show the result in front of the panel: the file button can be at the bottom of the screen. */
export function TrackDialog({
  tracks,
  fromSettings = false,
  onClose,
}: {
  tracks: GpxTrack[];
  fromSettings?: boolean;
  onClose: () => void;
}) {
  const { formatDistance } = useDistances();
  const follow = useFollowTrack();
  const current = useAppState().mode;
  const [mode, setMode] = useState<StreetMode>(current === "transit" ? "pedestrian" : current);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  const choose = tracks.some((track) => track.distanceM <= MAX_TRACK_M);
  const title = t(choose && tracks.length > 1 ? "trackPick" : "trackFollow");
  return (
    <dialog ref={dialog} className="qr-dialog track-dialog" aria-label={title} onClose={onClose}>
      <h2>{title}</h2>
      {fromSettings && choose ? (
        <>
          <p>{t("importTracks")}</p>
          <label className="trip-row">
            {t("travelMode")}
            <select value={mode} onChange={(e) => setMode(e.target.value as StreetMode)}>
              <option value="auto">{t("car")}</option>
              <option value="bicycle">{t("bike")}</option>
              <option value="pedestrian">{t("walk")}</option>
            </select>
          </label>
        </>
      ) : null}
      {!tracks.length ? <p role="alert">{t("trackInvalid")}</p> : null}
      {tracks.some((track) => track.distanceM > MAX_TRACK_M) ? (
        <p role="alert">{t("trackTooLong", { distance: formatDistance(MAX_TRACK_M) })}</p>
      ) : null}
      {choose ? (
        <div className="track-list">
          {tracks.map((track, i) => (
            <button
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed file order, names may repeat
              key={i}
              type="button"
              className="list-item"
              disabled={track.distanceM > MAX_TRACK_M}
              onClick={() => {
                dialog.current?.close();
                follow(track, fromSettings ? mode : undefined);
              }}
            >
              <span className="list-item-text">
                {tracks.length > 1 ? `${i + 1}. ` : null}
                <bdi>{track.name || t(tracks.length === 1 ? "trackChoose" : "trackFollow")}</bdi>
              </span>
              <span className="muted">{formatDistance(track.distanceM)}</span>
            </button>
          ))}
        </div>
      ) : null}
      <button type="button" className="action" onClick={() => dialog.current?.close()}>
        {t(choose ? "cancel" : "close")}
      </button>
    </dialog>
  );
}
