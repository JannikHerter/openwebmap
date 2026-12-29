import { useEffect, useRef } from "react";
import { formatDuration } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { useMap } from "../map/MapView.tsx";
import { myLocationPlace } from "../search/PlaceInput.tsx";
import type { Place } from "../search/photon.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { fromLocalInput, toLocalInput } from "../transit/time.ts";
import { Icon } from "../ui/Icon.tsx";
import { mapPadding } from "../ui/layout.ts";
import { ShareSpotButton } from "../ui/ShareSpotButton.tsx";
import {
  currentParkedMove,
  editParked,
  MAX_PARKED_NOTE,
  parkedTime,
  setParkedMove,
  useNow,
  useParked,
  useParkedMove,
} from "./parked.ts";
import "./parked.css";

/** What a ticket or a parking disc often allows, in minutes. */
const DURATIONS = [30, 60, 120];

/**
 * The parked car's own card, not a place card: that one asks our server for photos, weather and
 * reviews around the spot. Here nothing leaves the device until the user asks for the way back.
 */
export function ParkedCard({ place }: { place: Place }) {
  const [spot, setSpot] = useParked();
  const { overTrip, details } = useAppState();
  const dispatch = useDispatch();
  const map = useMap();
  const now = useNow();
  const move = useParkedMove();
  const moving = !!move;
  const locating = move?.locating;
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (document.activeElement === document.body) heading.current?.focus({ preventScroll: true });
    return () => setParkedMove(undefined);
  }, []);

  useEffect(() => {
    if (!map || !moving) return;
    const canvas = map.getCanvas();
    canvas.style.cursor = "crosshair";
    return () => {
      canvas.style.cursor = "";
    };
  }, [map, moving]);

  const walkBack = () => {
    dispatch({ type: "openDirections", to: place });
    dispatch({ type: "setMode", mode: "pedestrian" });
    myLocationPlace()
      .then((here) => dispatch({ type: "fillStart", place: here }))
      .catch(() => {}); // no position: the start stays empty for the user to choose
  };

  const moveToMe = async () => {
    const request = { locating: "busy" } as const;
    setParkedMove(request);
    const here = await myLocationPlace().catch(() => undefined);
    // The user may have moved the pin, pressed Done or started another request.
    if (currentParkedMove() !== request) return;
    if (!here) return setParkedMove({ locating: "failed" });
    editParked({ lngLat: here.lngLat });
    if (map && !map.getBounds().contains(here.lngLat))
      map.easeTo({ center: here.lngLat, padding: mapPadding(40) });
  };

  const until = spot?.until ? Date.parse(spot.until) : undefined;
  const setUntil = (ms: number | undefined) =>
    editParked({ until: ms === undefined ? undefined : new Date(ms).toISOString() });

  return (
    <article className="place-card" aria-label={t("parkedCar")}>
      <header className="place-header">
        <div className="place-icon">
          <Icon name="parking" size={22} />
        </div>
        <div>
          <h2 ref={heading} tabIndex={-1}>
            {t("parkedCar")}
          </h2>
          <p className="muted">
            {spot ? t("parkedSince", { time: parkedTime(spot.at, now) }) : t("parkedNone")}
          </p>
        </div>
      </header>
      {spot ? (
        <>
          <div className="place-actions parked-actions">
            <button type="button" className="action primary" onClick={walkBack}>
              <Icon name="walk" />
              <span>{t("parkedWalkBack")}</span>
            </button>
            <button
              type="button"
              className={`action${moving ? " active" : ""}`}
              aria-pressed={moving}
              onClick={() => setParkedMove(moving ? undefined : {})}
            >
              <Icon name="pin" />
              <span>{t("parkedMove")}</span>
            </button>
            <ShareSpotButton
              at={spot.lngLat}
              name={t("parkedCar")}
              className="action"
              labels={[t("share"), t("share")]}
            />
            <button
              type="button"
              className="action"
              onClick={() => {
                setSpot(null);
                // (over a trip: not to the small card this one was opened from)
                if (overTrip && details) dispatch({ type: "closePlace" });
                dispatch({ type: "closePlace" });
              }}
            >
              <Icon name="close" />
              <span>{t("forgetParking")}</span>
            </button>
          </div>

          {moving ? (
            <div className="parked-move">
              <p role="status">
                {t(locating === "failed" ? "locationUnavailable" : "parkedMoveHint")}
              </p>
              <div className="parked-row">
                <button
                  type="button"
                  className="chip-button"
                  disabled={locating === "busy"}
                  onClick={() => void moveToMe()}
                >
                  <Icon name="locate" size={16} />{" "}
                  {t(locating === "busy" ? "loading" : "parkedMoveToMe")}
                </button>
                <button
                  type="button"
                  className="chip-button active"
                  onClick={() => setParkedMove(undefined)}
                >
                  {t("done")}
                </button>
              </div>
            </div>
          ) : null}

          <label className="saved-field">
            <span>{t("placeNote")}</span>
            <input
              type="text"
              value={spot.note ?? ""}
              maxLength={MAX_PARKED_NOTE}
              placeholder={t("parkedNoteExample")}
              onChange={(e) => editParked({ note: e.target.value })}
            />
          </label>

          <fieldset className="parked-end">
            <legend>{t("parkedEnds")}</legend>
            <div className="parked-row">
              {DURATIONS.map((minutes) => (
                <button
                  key={minutes}
                  type="button"
                  className="chip-button"
                  onClick={() => setUntil(Date.now() + minutes * 60_000)}
                >
                  {t("parkedIn", { time: formatDuration(minutes * 60) })}
                </button>
              ))}
            </div>
            <div className="parked-row">
              <input
                type="datetime-local"
                aria-label={t("parkedEnds")}
                value={until === undefined ? "" : toLocalInput(until)}
                onChange={(e) => {
                  // (no time yet while it is typed; the × takes it away)
                  const time = fromLocalInput(e.target.value);
                  if (time !== undefined) setUntil(time);
                }}
              />
              {until === undefined ? null : (
                <button
                  type="button"
                  className="icon-button small"
                  aria-label={t("parkedNoEnd")}
                  title={t("parkedNoEnd")}
                  onClick={() => setUntil(undefined)}
                >
                  <Icon name="close" size={14} />
                </button>
              )}
            </div>
            {until === undefined ? null : (
              <p className={until <= now ? "parked-over" : undefined}>
                {until <= now
                  ? t("parkedEnded", { time: parkedTime(new Date(until).toISOString(), now) })
                  : t("parkedLeft", { time: formatDuration((until - now) / 1000) })}
              </p>
            )}
            {/* said before a time is relied on, not after */}
            <p className="muted small">{t("parkedNoReminder")}</p>
          </fieldset>
          <p className="muted small">{t("parkedPrivate")}</p>
        </>
      ) : null}
    </article>
  );
}
